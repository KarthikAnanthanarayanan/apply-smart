import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { supabase } from "../queries/client.js";
import {
  buildScoringInstruction,
  buildScoringRequest,
} from "../prompts/jobScoring.js";
import {
  mapRolesToStandardTitles,
  matchedFieldsChanged,
} from "../resumes/confirmProfile.js";
import { loadLatestResumeProfile } from "../resumes/uploadResume.js";
import { generateStructured } from "../services/gemini/structured.js";
import { jobDescription } from "../services/resume/jobDescription.js";
import { LEVELS } from "../services/resume/profile.js";

const CANDIDATE_LIMIT = 50; // jobs scored per run
const MAX_SYNONYM_RANK = 5; // the most standard titles a title is classified into
const SCORING_BATCH_SIZE = 50; // jobs per Gemini request
const GEMINI_REQUEST_INTERVAL_MS = 1_000;
const PAGE_SIZE = 1_000;

export interface Candidate {
  id: string;
  title: string;
  company_name: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  raw_data: unknown;
  best_rank: number; // closest synonym rank linking the job to one of the user's roles
}

// Loads up to limit unscored candidates linked through synonyms of rank maxRank or closer.
export type FetchCandidates = (
  maxRank: number,
  limit: number,
) => Promise<Candidate[]>;

// Starts with each role's closest standard titles (rank 1) and widens one rank at a time, up to
// MAX_SYNONYM_RANK, only while fewer than limit unscored jobs are found. maxRank is the widest rank searched.
export async function selectCandidates(
  fetchCandidates: FetchCandidates,
  limit = CANDIDATE_LIMIT,
): Promise<{ jobs: Candidate[]; maxRank: number }> {
  let jobs: Candidate[] = [];
  for (let maxRank = 1; maxRank <= MAX_SYNONYM_RANK; maxRank++) {
    jobs = await fetchCandidates(maxRank, limit);
    if (jobs.length >= limit) return { jobs, maxRank };
  }
  return { jobs, maxRank: MAX_SYNONYM_RANK };
}

export const ScoreSchema = z.object({
  job: z.number().int().min(0),
  score: z.number().int().min(0).max(100),
  matches: z.array(z.string()).max(3),
  checks: z.array(z.string()).max(3),
});
export type Score = z.infer<typeof ScoreSchema>;

export interface MatchRow {
  user_id: string;
  job_id: string;
  match_score: number;
  gemini_reasons: string[];
  gemini_checks: string[];
  scored_at: string;
}

const ProfileSchema = z.object({
  wanted_roles: z.array(z.string()).min(1),
  city: z.string().nullable(),
  state: z.string(),
  level: z.enum(LEVELS),
});
type Profile = z.infer<typeof ProfileSchema>;

// Scores the user's next candidate jobs and saves them to job_matches, which Realtime pushes to their feed.
export async function scoreMatches(userId: string): Promise<string[]> {
  const errors: string[] = [];

  const profile = await loadProfile(userId);
  if (!profile) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return errors;
  }
  const resume = await loadLatestResumeProfile(userId);
  if (!resume) {
    console.log(`user ${userId}: no parsed resume, nothing to score`);
    return errors;
  }

  // Confirming so this is normally a lookup only (gemini would have ran when saving profile).
  const mapping = await mapRolesToStandardTitles(profile.wanted_roles, errors);
  if (mapping.size === 0) {
    console.log(
      `user ${userId}: no wanted role has a standard title, nothing to score`,
    );
    return errors;
  }

  const titles = [...mapping.keys()];
  let jobs: Candidate[];
  let maxRank: number;
  try {
    ({ jobs, maxRank } = await selectCandidates(async (rank, limit) => {
      const { data, error } = await supabase.rpc("match_candidates", {
        p_user_id: userId,
        p_titles: titles,
        p_state: profile.state,
        p_max_rank: rank,
        p_limit: limit,
      });
      if (error) throw new Error(error.message);
      return data as Candidate[];
    }));
  } catch (err) {
    return [
      ...errors,
      `loading candidates failed: ${err instanceof Error ? err.message : String(err)}`,
    ];
  }
  console.log(
    `user ${userId}: scoring ${jobs.length} candidate jobs, widest rank used ${maxRank}`,
  );
  if (jobs.length === 0) return errors;

  const instruction = buildScoringInstruction({
    resume,
    wantedRoles: profile.wanted_roles,
    level: profile.level,
    city: profile.city,
    state: profile.state,
  });

  for (let start = 0; start < jobs.length; start += SCORING_BATCH_SIZE) {
    const batch = jobs.slice(start, start + SCORING_BATCH_SIZE);
    const label = `user ${userId}: scoring batch ${start / SCORING_BATCH_SIZE + 1}`;
    if (start > 0) await sleep(GEMINI_REQUEST_INTERVAL_MS);
    try {
      const answer = await generateStructured(
        z.array(z.unknown()),
        instruction,
        buildScoringRequest(batch.map(toScoringJob)),
        z.array(ScoreSchema),
      );
      const { scores, dropped } = validScores(answer);
      if (dropped > 0)
        console.warn(
          `${label}: dropped ${dropped} of ${answer.length} invalid scores`,
        );

      // The user changed their roles, state or level while Gemini was scoring, which cleared their matches:
      // these scores are for the old profile, so the run stops and the run that change queued takes over.
      const current = await loadProfile(userId);
      if (!current || matchedFieldsChanged(profile, current)) {
        console.log(`${label}: profile changed during scoring, stopping`);
        return errors;
      }

      const rows = toMatchRows(userId, batch, scores, new Date().toISOString());
      const { error } = await supabase
        .from("job_matches")
        .upsert(rows, { onConflict: "user_id,job_id" });
      if (error)
        errors.push(`${label}: saving matches failed: ${error.message}`);
    } catch (err) {
      errors.push(
        `${label}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return errors;
}

// Users with a confirmed profile and a parsed resume, the ones the nightly run queues a scoring run for.
export async function loadScorableUserIds(): Promise<string[]> {
  const ids: string[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, resumes!inner(id)")
      .neq("wanted_roles", "{}")
      .not("state", "is", null)
      .not("level", "is", null)
      .not("resumes.gemini_profile", "is", null)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error)
      throw new Error(`Could not load profiles to score: ${error.message}`);
    ids.push(...data.map((row) => row.id as string));
    if (data.length < PAGE_SIZE) break;
  }
  return ids;
}

async function loadProfile(userId: string): Promise<Profile | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("wanted_roles, city, state, level")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not load profile: ${error.message}`);
  const parsed = ProfileSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

function toScoringJob(job: Candidate) {
  const place = [job.city, job.state].filter(Boolean).join(", ");
  return {
    title: job.title,
    company: job.company_name,
    location: job.remote
      ? `Remote${place ? `, ${place}` : ""}`
      : place || "Australia",
    description: jobDescription(job.raw_data),
  };
}

// Each item of Gemini's answer checked on its own: valid scores are kept and only invalid items are dropped.
export function validScores(answer: unknown[]): {
  scores: Score[];
  dropped: number;
} {
  const scores: Score[] = [];
  for (const item of answer) {
    const parsed = ScoreSchema.safeParse(item);
    if (parsed.success) scores.push(parsed.data);
  }
  return { scores, dropped: answer.length - scores.length };
}

// Gemini's scores as job_matches rows. Answers for job numbers outside the batch, and repeats, are dropped;
// jobs Gemini skipped get no row and are scored on a later run.
export function toMatchRows(
  userId: string,
  batch: Pick<Candidate, "id">[],
  scores: Score[],
  scoredAt: string,
): MatchRow[] {
  const rows = new Map<string, MatchRow>();
  for (const score of scores) {
    const job = batch[score.job];
    if (!job || rows.has(job.id)) continue;
    rows.set(job.id, {
      user_id: userId,
      job_id: job.id,
      match_score: score.score,
      gemini_reasons: score.matches
        .map((reason) => reason.trim())
        .filter(Boolean),
      gemini_checks: score.checks.map((check) => check.trim()).filter(Boolean),
      scored_at: scoredAt,
    });
  }
  return [...rows.values()];
}
