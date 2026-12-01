import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { loadMatchCandidates, saveMatches } from "../../../database/queries/matches.js";
import { loadProfile as loadProfileRow } from "../../../database/queries/profiles.js";
import {
  buildScoringInstruction,
  buildScoringRequest,
} from "../ai/prompts/jobScoring.js";
import {
  mapRolesToStandardTitles,
  matchedFieldsChanged,
} from "../resumes/confirmProfile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { GeminiDailyQuotaError } from "../ai/gemini/client/errors.js";
import { generateStructured } from "../ai/gemini/structured.js";
import { generationPausedUntil } from "../ai/gemini/client/generate.js";
import { jobDescription } from "../jobs/ingest/jobDescription.js";
import { LEVELS } from "../resumes/profile.js";
import { errorMessage } from "../shared/errors.js";

const CANDIDATE_LIMIT = 50; // jobs scored per run
const MAX_SYNONYM_RANK = 5; // the most standard titles a title is classified into
const SCORING_BATCH_SIZE = 50; // jobs per Gemini request
const GEMINI_REQUEST_INTERVAL_MS = 1_000;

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

// Database and Gemini calls, passed in so tests can run without them.
export interface ScoringDeps {
  loadProfile: (userId: string) => Promise<unknown>;
  loadLatestResumeProfile: typeof loadLatestResumeProfile;
  mapRoles: (roles: string[], errors: string[]) => Promise<Map<string, string[]>>;
  loadMatchCandidates: typeof loadMatchCandidates;
  saveMatches: typeof saveMatches;
  generateStructured: typeof generateStructured;
  generationPausedUntil: typeof generationPausedUntil;
}

const scoringDeps: ScoringDeps = {
  loadProfile: loadProfileRow,
  loadLatestResumeProfile,
  mapRoles: (roles, errors) => mapRolesToStandardTitles(roles, errors),
  loadMatchCandidates,
  saveMatches,
  generateStructured,
  generationPausedUntil,
};

// How a run ended, for the nightly log: "nothing to score" is a user not ready to score (no confirmed profile, parsed
// resume or mapped role), "nothing new" one whose candidates have all been scored, "generation used up" one left for
// the next run because the day's generation quota or budget ran out.
export type ScoringOutcome =
  | "scored"
  | "nothing to score"
  | "nothing new"
  | "profile changed"
  | "generation used up";

export interface ScoringResult {
  outcome: ScoringOutcome;
  errors: string[];
}

// Scores the user's next candidate jobs and saves them to job_matches, which Realtime pushes to their feed.
export async function scoreMatches(
  userId: string,
  deps: ScoringDeps = scoringDeps,
): Promise<ScoringResult> {
  const errors: string[] = [];
  if (deps.generationPausedUntil() !== null) {
    console.log(`user ${userId}: generation is used up for the day, scoring waits for the next run`);
    return { outcome: "generation used up", errors };
  }
  const prepared = await prepareScoring(userId, errors, deps);
  if (typeof prepared === "string") return { outcome: prepared, errors };
  const { profile, jobs, instruction } = prepared;

  let saved = 0;
  let outcome: ScoringOutcome = "scored";
  for (let start = 0; start < jobs.length; start += SCORING_BATCH_SIZE) {
    const batch = jobs.slice(start, start + SCORING_BATCH_SIZE);
    const label = `user ${userId}: scoring batch ${start / SCORING_BATCH_SIZE + 1}`;
    if (start > 0) await sleep(GEMINI_REQUEST_INTERVAL_MS);
    try {
      if (await profileChanged(userId, profile, deps)) {
        console.log(`${label}: profile changed before scoring, stopping`);
        return { outcome: "profile changed", errors };
      }
      const answer = await deps.generateStructured(
        z.array(z.unknown()),
        instruction,
        buildScoringRequest(batch.map(toScoringJob)),
        z.array(ScoreSchema),
      );
      const result = await saveScores(userId, profile, batch, answer, label, deps);
      if (result === "profile changed") return { outcome: result, errors };
      if (typeof result === "string") errors.push(result);
      else saved += result;
    } catch (err) {
      // The rest are scored on a later run, once the quota resets.
      if (err instanceof GeminiDailyQuotaError) {
        outcome = "generation used up";
        break;
      }
      errors.push(
        `${label}: ${errorMessage(err)}`,
      );
    }
  }
  console.log(
    `user ${userId}: scored ${saved}/${jobs.length} candidate jobs, ${prepared.summary}`,
  );
  return { outcome, errors };
}

interface PreparedScoring {
  profile: Profile;
  jobs: Candidate[];
  instruction: string;
  summary: string; // how the candidates were found, for the log
}

// Loads what a run scores with and picks its candidate jobs, or says why there's nothing to send Gemini.
async function prepareScoring(
  userId: string,
  errors: string[],
  deps: ScoringDeps,
): Promise<PreparedScoring | "nothing to score" | "nothing new"> {
  const profile = await loadProfile(userId, deps);
  if (!profile) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return "nothing to score";
  }
  const resume = await deps.loadLatestResumeProfile(userId);
  if (!resume) {
    console.log(`user ${userId}: no parsed resume, nothing to score`);
    return "nothing to score";
  }

  // Confirming so this is normally a lookup only (gemini would have ran when saving profile)
  const mapping = await deps.mapRoles(profile.wanted_roles, errors);
  if (mapping.size === 0) {
    console.log(
      `user ${userId}: no wanted role has a standard title, nothing to score`,
    );
    return "nothing to score";
  }

  const titles = [...mapping.keys()]; // customTitles used to search for jobs indirectly
  let jobs: Candidate[];
  let maxRank: number;
  try {
    ({ jobs, maxRank } = await selectCandidates(
      async (rank, limit) =>
        (await deps.loadMatchCandidates(userId, titles, profile.state, rank, limit)) as Candidate[],
    ));
  } catch (err) {
    errors.push(
      `loading candidates failed: ${errorMessage(err)}`,
    );
    return "nothing to score";
  }

  // match_candidates leaves out jobs already in job_matches, so a user with none left costs no Gemini request.
  if (jobs.length === 0) {
    console.log(`user ${userId}: no new candidate jobs`);
    return "nothing new";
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
  deps: ScoringDeps,
): Promise<number | string> {
  const { scores, dropped } = validScores(answer);
  if (dropped > 0)
    console.warn(
      `${label}: dropped ${dropped} of ${answer.length} invalid scores`,
    );

  // The user changed their roles, state or level while Gemini was scoring so the run stops and that run takes over.
  if (await profileChanged(userId, profile, deps)) {
    console.log(`${label}: profile changed during scoring, stopping`);
    return "profile changed";
  }

  const rows = toMatchRows(userId, batch, scores, new Date().toISOString());
  const saveError = await deps.saveMatches(rows);
  if (saveError) return `${label}: saving matches failed: ${saveError}`;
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

async function loadProfile(userId: string, deps: ScoringDeps): Promise<Profile | null> {
  const parsed = ProfileSchema.safeParse(await deps.loadProfile(userId));
  return parsed.success ? parsed.data : null;
}

async function profileChanged(
  userId: string,
  scoredFor: Profile,
  deps: ScoringDeps,
): Promise<boolean> {
  const current = await loadProfile(userId, deps);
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
