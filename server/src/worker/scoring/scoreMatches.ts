import { setTimeout as sleep } from "node:timers/promises";
import type { InlinedRequest } from "@google/genai";
import { z } from "zod";
import { ensureResumeEmbedding } from "../../embeddings/embeddings.js";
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
import { runBatch } from "../../services/gemini/batch.js";
import {
  generateStructured,
  parseStructured,
  structuredConfig,
} from "../../services/gemini/structured.js";
import { jobDescription } from "../../services/resume/jobDescription.js";
import { LEVELS } from "../../services/resume/profile.js";

const CANDIDATE_LIMIT = 50; // jobs scored per run
const MAX_SYNONYM_RANK = 5; // the most standard titles a title is classified into
const SCORING_BATCH_SIZE = 50; // jobs per Gemini request
const GEMINI_REQUEST_INTERVAL_MS = 1_000;
const PAGE_SIZE = 1_000;
const VECTOR_CANDIDATE_LIMIT = 100; // jobs nearest the resume considered per run
const CLOSE_SIMILARITY = 0.7; // a resume match this close ranks with the title matches

export interface Candidate {
  id: string;
  title: string;
  company_name: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  raw_data: unknown;
  best_rank: number | null; // closest synonym rank linking the job to one of the user's roles
  similarity: number | null; // how close the job is to the user's resume, when found that way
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
      errors.push(
        `${label}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  console.log(
    `user ${userId}: scored ${saved}/${jobs.length} candidate jobs, ${prepared.summary}`,
  );
  return errors;
}

// Nightly: scores every user's candidates in one Batch API job instead of one live request per batch. Returns the users
// to score live instead (all of them when the batch fails or times out), so the night still completes.
export async function scoreUsersInBatch(
  userIds: string[],
  runBatchJob: typeof runBatch = runBatch,
): Promise<{ liveUserIds: string[] }> {
  interface Request {
    userId: string;
    profile: Profile;
    batch: Candidate[];
    label: string;
  }
  const requests: Request[] = [];
  const inlined: InlinedRequest[] = [];
  const unprepared: string[] = []; // couldn't be prepared here; the live run tries again
  for (const userId of userIds) {
    const errors: string[] = [];
    try {
      const prepared = await prepareScoring(userId, errors);
      if (!prepared) continue;
      const config = structuredConfig(prepared.instruction, z.array(ScoreSchema));
      for (let start = 0; start < prepared.jobs.length; start += SCORING_BATCH_SIZE) {
        const batch = prepared.jobs.slice(start, start + SCORING_BATCH_SIZE);
        const label = `user ${userId}: scoring batch ${start / SCORING_BATCH_SIZE + 1}`;
        requests.push({ userId, profile: prepared.profile, batch, label });
        inlined.push({
          contents: buildScoringRequest(batch.map(toScoringJob)),
          config,
          metadata: { key: label },
        });
      }
    } catch (err) {
      errors.push(`user ${userId}: ${err instanceof Error ? err.message : String(err)}`);
      unprepared.push(userId);
    } finally {
      if (errors.length > 0) console.error(errors.join("\n"));
    }
  }
  if (requests.length === 0) return { liveUserIds: unprepared };

  const users = [...new Set(requests.map((r) => r.userId))];
  let responses: Awaited<ReturnType<typeof runBatch>>;
  try {
    responses = await runBatchJob(inlined, { displayName: "score-matches" });
  } catch (err) {
    console.warn(
      `Batch API scoring failed, scoring ${users.length} users live instead: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { liveUserIds: [...users, ...unprepared] };
  }

  const live = new Set<string>();
  const stopped = new Set<string>();
  let saved = 0;
  for (const [i, request] of requests.entries()) {
    const { userId, label } = request;
    if (live.has(userId) || stopped.has(userId)) continue;
    const response = responses[i]!;
    try {
      if (response instanceof Error) throw response;
      const answer = parseStructured(z.array(z.unknown()), response);
      const outcome = await saveScores(userId, request.profile, request.batch, answer, label);
      if (outcome === "profile changed") stopped.add(userId);
      else if (typeof outcome === "string") throw new Error(outcome);
      else saved += outcome;
    } catch (err) {
      console.warn(`${label}: ${err instanceof Error ? err.message : String(err)}, scoring this user live instead`);
      live.add(userId);
    }
  }
  console.log(
    `Batch API scored ${saved} jobs for ${users.length - live.size} users; ${live.size} users left to score live`,
  );
  return { liveUserIds: [...live, ...unprepared] };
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
      `user ${userId}: no wanted role has a standard title, using resume similarity only`,
    );
  }

  const titles = [...mapping.keys()]; // customTitles used to search for jobs indirectly
  let titleJobs: Candidate[] = [];
  let maxRank = 0;
  try {
    if (titles.length > 0)
      ({ jobs: titleJobs, maxRank } = await selectCandidates(async (rank, limit) => {
        const { data, error } = await supabase.rpc("match_candidates", {
          p_user_id: userId,
          p_titles: titles,
          p_state: profile.state,
          p_max_rank: rank,
          p_limit: limit,
        });
        if (error) throw new Error(error.message);
        return (data as Candidate[]).map((job) => ({ ...job, similarity: null }));
      }));
  } catch (err) {
    errors.push(
      `loading candidates failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }

  const vectorJobs = await loadVectorCandidates(userId, profile.state);
  const jobs = mergeCandidates(titleJobs, vectorJobs, profile.state);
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
    summary: `${titleJobs.length} by title (widest synonym rank ${maxRank}), ${vectorJobs.length} by resume similarity`,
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

// The jobs nearest the user's resume. Scoring goes on with title candidates alone when this fails (a warning, not an
// error, so the run isn't retried for it).
async function loadVectorCandidates(
  userId: string,
  state: string,
): Promise<Candidate[]> {
  try {
    await ensureResumeEmbedding(userId);
    const { data, error } = await supabase.rpc("match_vector_candidates", {
      p_user_id: userId,
      p_state: state,
      p_limit: VECTOR_CANDIDATE_LIMIT,
    });
    if (error) throw new Error(error.message);
    return (data as Omit<Candidate, "best_rank">[]).map((job) => ({
      ...job,
      best_rank: null,
    }));
  } catch (err) {
    console.warn(
      `user ${userId}: loading similar jobs failed, using title matches only: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}

// Title matches and resume-similarity matches as one shortlist, each job once. Title matches and close similarity
// matches come first; within each group, jobs in the user's state, then remote, then elsewhere; then the closest
// synonym rank, then the most similar.
export function mergeCandidates(
  titleJobs: Candidate[],
  vectorJobs: Candidate[],
  state: string,
  limit = CANDIDATE_LIMIT,
): Candidate[] {
  const byId = new Map<string, Candidate>();
  for (const job of titleJobs) byId.set(job.id, { ...job });
  for (const job of vectorJobs) {
    const known = byId.get(job.id);
    if (known) known.similarity = job.similarity;
    else byId.set(job.id, job);
  }
  const strong = (job: Candidate) =>
    job.best_rank !== null || (job.similarity ?? 0) >= CLOSE_SIMILARITY;
  const place = (job: Candidate) =>
    job.state === state ? 0 : job.remote ? 1 : 2;
  return [...byId.values()]
    .map((job, order) => ({ job, order }))
    .sort(
      (a, b) =>
        Number(strong(b.job)) - Number(strong(a.job)) ||
        place(a.job) - place(b.job) ||
        (a.job.best_rank ?? Infinity) - (b.job.best_rank ?? Infinity) ||
        (b.job.similarity ?? 0) - (a.job.similarity ?? 0) ||
        a.order - b.order,
    )
    .slice(0, limit)
    .map(({ job }) => job);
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
