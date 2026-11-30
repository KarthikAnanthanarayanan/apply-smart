import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { supabase } from "../../../../database/queries/client.js";
import {
  buildScoringInstruction,
  buildScoringRequest,
} from "../../prompts/jobScoring.js";
import {
  mapRolesToStandardTitles,
  matchedFieldsChanged,
} from "../../resumes/confirmProfile.js";
import { loadLatestResumeProfile } from "../../resumes/resumes.js";
import { isDailyQuotaError } from "../../services/gemini/client.js";
import { generateStructured } from "../../services/gemini/structured.js";
import { jobDescription } from "../../services/resume/jobDescription.js";
import { LEVELS } from "../../services/resume/profile.js";
import { errorMessage } from "../../errors.js";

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

// Gemini structure for output
const ScoreSchema = z.object({
  job: z.number().int().min(0),
  score: z.number().int().min(0).max(100),
  matches: z.array(z.string()).max(3),
  checks: z.array(z.string()).max(3),
});
export type Score = z.infer<typeof ScoreSchema>;

// Job matches structure that is saved to job_matches
interface MatchRow {
  user_id: string;
  job_id: string;
  match_score: number;
  gemini_reasons: string[];
  gemini_checks: string[];
  scored_at: string;
}

// User's profile (zod is for anything we didn't create and any data that needs validation)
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
  const prepared = await prepareScoring(userId, errors);
  if (!prepared) return errors;
  const { profile, jobs, instruction } = prepared;

  let saved = 0;
  for (let start = 0; start < jobs.length; start += SCORING_BATCH_SIZE) {
    const batch = jobs.slice(start, start + SCORING_BATCH_SIZE);
    const label = `user ${userId}: scoring batch ${start / SCORING_BATCH_SIZE + 1}`;
    if (start > 0) await sleep(GEMINI_REQUEST_INTERVAL_MS);
    try {
      if (await profileChanged(userId, profile)) {
        console.log(`${label}: profile changed before scoring, stopping`);
        return errors;
      }
      const answer = await generateStructured(
        z.array(z.unknown()),
        instruction,
        buildScoringRequest(batch.map(toScoringJob)),
        z.array(ScoreSchema),
      );
      const outcome = await saveScores(userId, profile, batch, answer, label);
      if (outcome === "profile changed") return errors;
      if (typeof outcome === "string") errors.push(outcome);
      else saved += outcome;
    } catch (err) {
      // The rest are scored on a later run, once the quota resets.
      if (isDailyQuotaError(err)) break;
      errors.push(
        `${label}: ${errorMessage(err)}`,
      );
    }
  }
  console.log(
    `user ${userId}: scored ${saved}/${jobs.length} candidate jobs, ${prepared.summary}`,
  );
  return errors;
}

interface PreparedScoring {
  profile: Profile;
  jobs: Candidate[];
  instruction: string;
  summary: string; // how the candidates were found, for the log
}

// Loads what a run scores with and picks its candidate jobs. Null when there's nothing to score.
async function prepareScoring(
  userId: string,
  errors: string[],
): Promise<PreparedScoring | null> {
  const profile = await loadProfile(userId);
  if (!profile) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return null;
  }
  const resume = await loadLatestResumeProfile(userId);
  if (!resume) {
    console.log(`user ${userId}: no parsed resume, nothing to score`);
    return null;
  }

  // Confirming so this is normally a lookup only (gemini would have ran when saving profile)
  const mapping = await mapRolesToStandardTitles(profile.wanted_roles, errors);
  if (mapping.size === 0) {
    console.log(
      `user ${userId}: no wanted role has a standard title, nothing to score`,
    );
    return null;
  }

  const titles = [...mapping.keys()]; // customTitles used to search for jobs indirectly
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
    errors.push(
      `loading candidates failed: ${errorMessage(err)}`,
    );
    return null;
  }

  if (jobs.length === 0) {
    console.log(`user ${userId}: no new candidate jobs`);
    return null;
  }

  const instruction = buildScoringInstruction({
    resume,
    wantedRoles: profile.wanted_roles,
    level: profile.level,
    city: profile.city,
    state: profile.state,
  });
  return {
    profile,
    jobs,
    instruction,
    summary: `widest synonym rank ${maxRank}`,
  };
}

// Saves one batch's scores. The number saved, or why nothing was.
async function saveScores(
  userId: string,
  profile: Profile,
  batch: Candidate[],
  answer: unknown[],
  label: string,
): Promise<number | string> {
  const { scores, dropped } = validScores(answer);
  if (dropped > 0)
    console.warn(
      `${label}: dropped ${dropped} of ${answer.length} invalid scores`,
    );

  // The user changed their roles, state or level while Gemini was scoring so the run stops and that run takes over.
  if (await profileChanged(userId, profile)) {
    console.log(`${label}: profile changed during scoring, stopping`);
    return "profile changed";
  }

  const rows = toMatchRows(userId, batch, scores, new Date().toISOString());
  const { error } = await supabase
    .from("job_matches")
    .upsert(rows, { onConflict: "user_id,job_id" });
  if (error) return `${label}: saving matches failed: ${error.message}`;
  return rows.length;
}

// HELPER FUNCTIONS.

// Starts with each role's closest standard titles (rank 1) and widens up to 5 until jobs is at least 50

type FetchCandidates = (maxRank: number, limit: number) => Promise<Candidate[]>;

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

export async function loadScorableUserIds(): Promise<string[]> {
  const ids: string[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, resumes!inner(id)")
      .neq("wanted_roles", "{}")
      .not("state", "is", null)
      .not("level", "is", null)
      .eq("resumes.parse_status", "ready")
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

async function profileChanged(
  userId: string,
  scoredFor: Profile,
): Promise<boolean> {
  const current = await loadProfile(userId);
  return !current || matchedFieldsChanged(scoredFor, current);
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
