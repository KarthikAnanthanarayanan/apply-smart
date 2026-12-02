import { z } from "zod";
import { loadMatchCandidates, saveMatches } from "../../../database/queries/matches.js";
import { loadExistingJobIds } from "../../../database/queries/jobs.js";
import { normaliseTitle } from "../../../database/queries/titleSynonyms.js";
import { loadProfile as loadProfileRow } from "../../../database/queries/profiles.js";
import {
  buildNoteRewriteInstruction,
  buildNoteRewriteRequest,
  buildScoringInstruction,
  buildScoringRequest,
  type CandidateContext,
} from "../ai/prompts/jobScoring.js";
import { noteProblem, withoutLabel } from "./noteRules.js";
import {
  mapRolesToStandardTitles,
  matchedFieldsChanged,
} from "../resumes/confirmProfile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { GeminiDailyQuotaError } from "../ai/llm/client/errors.js";
import { generateStructured } from "../ai/llm/structured.js";
import { generationPausedUntil } from "../ai/llm/client/generate.js";
import { scoringDescription } from "../jobs/ingest/adSections.js";
import { LEVELS } from "../resumes/profile.js";
import { errorMessage } from "../shared/errors.js";
import { retrySave, saveFailed } from "../shared/retrySave.js";

const CANDIDATE_LIMIT = 250; // jobs scored per run
// Four scoring requests and at most one rewrite request: a run never costs more than five.
const SCORING_REQUESTS = 4;
const SCORING_BATCH_SIZE = Math.ceil(CANDIDATE_LIMIT / SCORING_REQUESTS); // jobs per Gemini request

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
export const scoringDeps = {
  loadProfile: loadProfileRow,
  loadLatestResumeProfile,
  mapRoles: (roles: string[], errors: string[]) => mapRolesToStandardTitles(roles, errors),
  loadMatchCandidates,
  saveMatches,
  loadExistingJobIds,
  generateStructured,
  generationPausedUntil,
};

// How a run ended, for the nightly log: "nothing to score" is a user not ready to score (no confirmed profile, parsed
// resume or mapped role), "nothing new" one whose candidates have all been scored, "generation used up" one left for
// the next run because the day's generation quota or budget ran out.
type ScoringOutcome =
  | "scored"
  | "nothing to score"
  | "nothing new"
  | "profile changed"
  | "generation used up";

interface ScoringResult {
  outcome: ScoringOutcome;
  errors: string[];
}

// Scores the user's next candidate jobs and saves them to job_matches, which Realtime pushes to their feed.
export async function scoreMatches(
  userId: string,
  deps = scoringDeps,
): Promise<ScoringResult> {
  const errors: string[] = [];
  if (deps.generationPausedUntil() !== null) {
    console.log(`user ${userId}: generation is used up for the day, scoring waits for the next run`);
    return { outcome: "generation used up", errors };
  }
  const prepared = await prepareScoring(userId, errors, deps);
  if (typeof prepared === "string") return { outcome: prepared, errors };
  const { profile, jobs, instruction } = prepared;

  const held: HeldNotes = new Map();
  let saved = 0;
  let outcome: ScoringOutcome = "scored";
  for (let start = 0; start < jobs.length; start += SCORING_BATCH_SIZE) {
    const batch = jobs.slice(start, start + SCORING_BATCH_SIZE);
    const label = `user ${userId}: scoring batch ${start / SCORING_BATCH_SIZE + 1}`;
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
      const result = await saveScores(userId, profile, batch, answer, label, held, deps);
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
  if (held.size > 0 && outcome === "scored") {
    const rewriteOutcome = await rewriteHeldNotes(userId, profile, prepared.candidate, held, errors, deps);
    if (rewriteOutcome) outcome = rewriteOutcome;
  }
  return { outcome, errors };
}

interface PreparedScoring {
  profile: Profile;
  candidate: CandidateContext;
  jobs: Candidate[];
  instruction: string;
  summary: string; // how the candidates were found, for the log
}

// Loads what a run scores with and picks its candidate jobs, or says why there's nothing to send Gemini.
async function prepareScoring(
  userId: string,
  errors: string[],
  deps: typeof scoringDeps,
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
  const titles = [...new Set([...mapping.keys(), ...profile.wanted_roles.map(normaliseTitle).filter(Boolean)])];
  let jobs: Candidate[];
  try {
    jobs = (await deps.loadMatchCandidates(userId, titles, CANDIDATE_LIMIT)) as Candidate[];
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

  const candidate = { resume, wantedRoles: profile.wanted_roles, level: profile.level };
  const instruction = buildScoringInstruction(candidate);
  return {
    profile,
    candidate,
    jobs,
    instruction,
    summary: `${mapping.size}/${titles.length} roles with standard titles`,
  };
}

// Saves one batch's scores. The number saved, or why nothing was.
async function saveScores(
  userId: string,
  profile: Profile,
  batch: Candidate[],
  answer: unknown[],
  label: string,
  held: HeldNotes,
  deps: typeof scoringDeps,
): Promise<number | string> {
  const { scores, dropped } = validScores(answer);
  if (dropped > 0)
    console.warn(
      `${label}: dropped ${dropped} of ${answer.length} invalid scores`,
    );

  // The user changed their roles or level while Gemini was scoring so the run stops and that run takes over.
  if (await profileChanged(userId, profile, deps)) {
    console.log(`${label}: profile changed during scoring, stopping`);
    return "profile changed";
  }

  const rows = toMatchRows(userId, batch, scores, new Date().toISOString());
  if (rows.length < batch.length)
    console.warn(`${label}: Gemini scored ${rows.length} of ${batch.length} jobs, the rest wait for the next run`);
  holdBrokenNotes(rows, batch, held);
  const { saved, error } = await saveExisting(rows, deps);
  if (error) return `${label}: saving matches failed: ${error}`;
  return saved;
}

// HELPER FUNCTIONS.

// Saves rows, leaving out any whose job was deleted while Gemini scored it. How many were saved, or why none were.
async function saveExisting(rows: MatchRow[], deps: typeof scoringDeps): Promise<{ saved: number; error: string | null }> {
  const saveError = await retrySave(() => deps.saveMatches(rows), saveFailed);
  if (!saveError) return { saved: rows.length, error: null };
  if (!/foreign key/i.test(saveError)) return { saved: 0, error: saveError };
  const existing = await retrySave(() => deps.loadExistingJobIds(rows.map((row) => row.job_id)));
  const kept = rows.filter((row) => existing.has(row.job_id));
  const error = kept.length > 0 ? await retrySave(() => deps.saveMatches(kept), saveFailed) : null;
  return { saved: error ? 0 : kept.length, error };
}

async function loadProfile(userId: string, deps: typeof scoringDeps): Promise<Profile | null> {
  const parsed = ProfileSchema.safeParse(await deps.loadProfile(userId));
  return parsed.success ? parsed.data : null;
}

async function profileChanged(
  userId: string,
  scoredFor: Profile,
  deps: typeof scoringDeps,
): Promise<boolean> {
  const current = await loadProfile(userId, deps);
  return !current || matchedFieldsChanged(scoredFor, current);
}

function toScoringJob(job: Candidate) {
  return {
    title: job.title,
    company: job.company_name,
    description: scoringDescription(job.raw_data),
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

// The notes a run held back because they broke a rule, by job id: saved without them, then rewritten in one request.
type HeldNotes = Map<string, { row: MatchRow; job: string; reasons: string[]; checks: string[]; broken: Map<string, string> }>;

// Strips labels from every note and takes out the ones that break a rule, keeping each row's notes in order so a
// rewritten note goes back where it was. A broken note is never saved.
export function holdBrokenNotes(rows: MatchRow[], batch: Pick<Candidate, "id" | "title" | "company_name">[], held: HeldNotes): void {
  for (const row of rows) {
    const reasons = row.gemini_reasons.map(withoutLabel).filter(Boolean);
    const checks = row.gemini_checks.map(withoutLabel).filter(Boolean);
    const broken = new Map<string, string>();
    for (const note of [...reasons, ...checks]) {
      const problem = noteProblem(note);
      if (problem) broken.set(note, problem);
    }
    row.gemini_reasons = reasons.filter((note) => !broken.has(note));
    row.gemini_checks = checks.filter((note) => !broken.has(note));
    if (broken.size === 0) continue;
    const job = batch.find((j) => j.id === row.job_id);
    held.set(row.job_id, { row, job: job ? `${job.title} at ${job.company_name}` : "this job", reasons, checks, broken });
  }
}

const RewriteSchema = z.object({ note: z.number().int().min(0), text: z.string() });

// One request rewrites every held note. A rewrite that still breaks a rule, or comes back empty, is dropped, and so is
// every held note when the request fails.
async function rewriteHeldNotes(
  userId: string,
  profile: Profile,
  candidate: CandidateContext,
  held: HeldNotes,
  errors: string[],
  deps: typeof scoringDeps,
): Promise<ScoringOutcome | null> {
  const notes = [...held.values()].flatMap(({ job, reasons, broken }) =>
    [...broken].map(([note, problem]) => ({ kind: reasons.includes(note) ? ("match" as const) : ("check" as const), job, note, problem })),
  );
  const label = `user ${userId}: rewriting ${notes.length} notes`;
  const rewritten = new Map<string, string>();
  try {
    const answer = await deps.generateStructured(
      z.array(z.unknown()),
      buildNoteRewriteInstruction(candidate),
      buildNoteRewriteRequest(notes),
      z.array(RewriteSchema),
    );
    for (const item of answer) {
      const parsed = RewriteSchema.safeParse(item);
      const original = parsed.success ? notes[parsed.data.note] : undefined;
      if (!parsed.success || !original || rewritten.has(original.note)) continue;
      const text = withoutLabel(parsed.data.text);
      if (text && !noteProblem(text)) rewritten.set(original.note, text);
    }
  } catch (err) {
    if (err instanceof GeminiDailyQuotaError) return "generation used up";
    errors.push(`${label}: ${errorMessage(err)}`);
    return null;
  }
  console.log(`${label}: ${rewritten.size} rewritten, ${notes.length - rewritten.size} dropped`);
  if (rewritten.size === 0) return null;

  if (await profileChanged(userId, profile, deps)) return "profile changed";
  const rows = [...held.values()].flatMap(({ row, reasons, checks, broken }) => {
    const restore = (list: string[]) => list.flatMap((note) => (broken.has(note) ? (rewritten.has(note) ? [rewritten.get(note)!] : []) : [note]));
    const changed = [...broken.keys()].some((note) => rewritten.has(note));
    return changed ? [{ ...row, gemini_reasons: restore(reasons), gemini_checks: restore(checks) }] : [];
  });
  const { error } = await saveExisting(rows, deps);
  if (error) errors.push(`${label}: saving rewritten notes failed: ${error}`);
  return null;
}
