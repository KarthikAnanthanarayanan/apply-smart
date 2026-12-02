import { createHash } from "node:crypto";
import { z } from "zod";
import { loadMatchCandidates, saveMatches } from "../../../database/queries/matches.js";
import { loadCachedScores, saveCachedScores, type CachedScore } from "../../../database/queries/scoringCache.js";
import { loadExistingJobIds } from "../../../database/queries/jobs.js";
import { normaliseTitle } from "../../../database/queries/titleSynonyms.js";
import { loadProfile as loadProfileRow } from "../../../database/queries/profiles.js";
import {
  buildNoteRewriteInstruction,
  buildNoteRewriteRequest,
  buildScoringInstruction,
  buildScoringRequest,
  meetsStudyStage,
  SCORING_PROMPT_VERSION,
  type CandidateContext,
} from "../ai/prompts/jobScoring.js";
import { scoringKey } from "./scoringKey.js";
import { checkProblem, closestAcceptable, noteProblem, withoutLabel } from "./noteRules.js";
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

const CANDIDATE_LIMIT = 250; // scoring keys per run: postings that share one are scored once and take one place
const CANDIDATE_FETCH_LIMIT = 1_000; // postings loaded to fill those places
// Four scoring requests and at most one rewrite request: a run never costs more than five.
const SCORING_REQUESTS = 4;
const SCORING_BATCH_SIZE = Math.ceil(CANDIDATE_LIMIT / SCORING_REQUESTS); // jobs per Gemini request
const REWRITE_AD_CHARS = 700; // of each job's ad, sent with its notes to be rewritten

export interface Candidate {
  id: string;
  title: string;
  company_name: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  raw_data: unknown;
  best_rank: number; // closest synonym rank linking the job to one of the user's roles
  scoring_key?: string; // worked out from the job when not given
}

// Gemini structure for output: each note with what it says about the job's stated requirements, for the tie-break
// and for holding back a check about a requirement they already meet.
export const RESUME_SHOWS = ["no", "partly", "not stated", "yes"] as const;
const ScoreSchema = z.object({
  job: z.number().int().min(0),
  score: z.number().int().min(0).max(100),
  matches: z
    .array(
      z.object({
        note: z.string().trim().min(1),
        meets_requirement: z.boolean().describe("true when this match shows they meet a requirement the job's ad states"),
      }),
    )
    .min(1)
    .max(3),
  checks: z
    .array(
      z.object({
        note: z.string().trim().min(1),
        resume_shows: z.enum(RESUME_SHOWS).describe("whether their resume shows the requirement this check names"),
      }),
    )
    .min(1)
    .max(3),
});
export type Score = z.infer<typeof ScoreSchema>;

// The most a score rises for the stated requirements its notes show they meet, one point each.
const MAX_TIE_BREAK = 4;
// The top of each score band (24, 49, 69, 84, 100) and each cap (30, 50, 70): a tie-break never lifts a score past the
// first of these at or above it.
const SCORE_CEILINGS = [24, 30, 49, 50, 69, 70, 84, 100];

// Separates jobs Gemini gave the same score: a point for each stated requirement the notes show they meet, up to
// MAX_TIE_BREAK, never crossing into the next band or past a cap.
export function tieBroken(score: number, requirementsMet: number): number {
  const ceiling = SCORE_CEILINGS.find((top) => top >= score) ?? 100;
  return Math.min(score + Math.min(Math.max(requirementsMet, 0), MAX_TIE_BREAK), ceiling);
}

// How many stated requirements a score's notes show they meet: matches that meet one, and checks about one they meet.
export function requirementsMet(score: Pick<Score, "matches" | "checks">): number {
  return score.matches.filter((match) => match.meets_requirement).length + score.checks.filter((check) => check.resume_shows === "yes").length;
}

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
  loadCachedScores,
  saveCachedScores,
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
  const fromCache = await saveCachedRows(userId, prepared, deps);
  if (typeof fromCache === "string") errors.push(fromCache);
  else saved += fromCache;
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
      const result = await saveScores(userId, profile, batch, answer, label, held, prepared, deps);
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
    `user ${userId}: scored ${saved}/${prepared.postings} candidate jobs, ${prepared.summary}`,
  );
  if (held.size > 0 && outcome === "scored") {
    const rewriteOutcome = await rewriteHeldNotes(userId, profile, prepared, held, errors, deps);
    if (rewriteOutcome) outcome = rewriteOutcome;
  }
  if (outcome === "profile changed") return { outcome, errors };
  const cacheError = await retrySave(() => deps.saveCachedScores(cacheRows(userId, prepared)), saveFailed);
  if (cacheError) errors.push(`user ${userId}: saving scores to the cache failed: ${cacheError}`);
  return { outcome, errors };
}

interface PreparedScoring {
  profile: Profile;
  candidate: CandidateContext;
  jobs: Candidate[]; // one posting per scoring key Gemini scores, in key order
  postingsByJob: Map<string, Candidate[]>; // each of those postings' scoring key's postings
  cached: Map<string, CachedScore>; // scoring key -> cached score and notes
  cachedPostings: Map<string, Candidate[]>; // scoring key -> postings scored from the cache
  scored: Map<string, MatchRow>; // the scores and notes saved this run for jobs, by job id
  profileHash: string;
  postings: number;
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
  let found: Candidate[];
  try {
    found = (await deps.loadMatchCandidates(userId, titles, CANDIDATE_FETCH_LIMIT)) as Candidate[];
  } catch (err) {
    errors.push(
      `loading candidates failed: ${errorMessage(err)}`,
    );
    return "nothing to score";
  }

  // match_candidates leaves out jobs already in job_matches, so a user with none left costs no Gemini request.
  if (found.length === 0) {
    console.log(`user ${userId}: no new candidate jobs`);
    return "nothing new";
  }

  const candidate = { resume, wantedRoles: profile.wanted_roles, level: profile.level };
  const groups = groupByScoringKey(found, CANDIDATE_LIMIT);
  const hash = profileHash(candidate);
  let cached: Map<string, CachedScore>;
  try {
    cached = await deps.loadCachedScores(userId, hash, SCORING_PROMPT_VERSION, [...groups.keys()]);
  } catch (err) {
    errors.push(`loading cached scores failed: ${errorMessage(err)}`);
    cached = new Map();
  }
  const toScore = [...groups].filter(([key]) => !cached.has(key)).sort(([a], [b]) => (a < b ? -1 : 1));
  const instruction = buildScoringInstruction(candidate);
  const postings = [...groups.values()].reduce((sum, group) => sum + group.length, 0);
  return {
    profile,
    candidate,
    jobs: toScore.map(([, group]) => group[0]!),
    postingsByJob: new Map(toScore.map(([, group]) => [group[0]!.id, group])),
    cached,
    cachedPostings: new Map([...groups].filter(([key]) => cached.has(key))),
    scored: new Map(),
    profileHash: hash,
    postings,
    instruction,
    summary: `${mapping.size}/${titles.length} roles with standard titles, ${groups.size} scoring keys, ${cached.size} from the cache`,
  };
}

// The candidates by scoring key, in the order match_candidates found them, up to limit keys. Each key's postings are
// in job id order, so the first is the one sent to Gemini.
export function groupByScoringKey(candidates: Candidate[], limit: number): Map<string, Candidate[]> {
  const groups = new Map<string, Candidate[]>();
  for (const job of candidates) {
    const key = job.scoring_key ?? scoringKey(job);
    const group = groups.get(key);
    if (group) group.push(job);
    else if (groups.size < limit) groups.set(key, [job]);
  }
  for (const group of groups.values()) group.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return groups;
}

// What the scores depend on from the person: their parsed resume, roles and level. A change to any of them means a
// new hash, so nothing cached for the old one is reused.
export function profileHash(candidate: CandidateContext): string {
  return createHash("sha256").update(stableJson(candidate)).digest("hex").slice(0, 32);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

// Saves the cached score and notes for every posting of a cached scoring key. The number saved, or why none were.
async function saveCachedRows(userId: string, prepared: PreparedScoring, deps: typeof scoringDeps): Promise<number | string> {
  const scoredAt = new Date().toISOString();
  const rows = [...prepared.cachedPostings].flatMap(([key, group]) => {
    const hit = prepared.cached.get(key)!;
    return group.map((job) => ({
      user_id: userId,
      job_id: job.id,
      match_score: hit.score,
      gemini_reasons: hit.matches,
      gemini_checks: hit.checks,
      scored_at: scoredAt,
    }));
  });
  if (rows.length === 0) return 0;
  const { saved, error } = await saveExisting(rows, deps);
  return error ? `user ${userId}: saving cached scores failed: ${error}` : saved;
}

// The run's new scores and notes, one row per scoring key, for the cache.
function cacheRows(userId: string, prepared: PreparedScoring) {
  return [...prepared.scored].map(([jobId, row]) => ({
    user_id: userId,
    profile_hash: prepared.profileHash,
    prompt_version: SCORING_PROMPT_VERSION,
    scoring_key: keyOf(prepared, jobId),
    score: row.match_score,
    matches: row.gemini_reasons,
    checks: row.gemini_checks,
  }));
}

function keyOf(prepared: PreparedScoring, jobId: string): string {
  const job = prepared.postingsByJob.get(jobId)![0]!;
  return job.scoring_key ?? scoringKey(job);
}

// A row for every posting that shares the scored job's scoring key.
function forEveryPosting(rows: MatchRow[], prepared: PreparedScoring): MatchRow[] {
  return rows.flatMap((row) => (prepared.postingsByJob.get(row.job_id) ?? [{ id: row.job_id }]).map((job) => ({ ...row, job_id: job.id })));
}

// Saves one batch's scores. The number saved, or why nothing was.
async function saveScores(
  userId: string,
  profile: Profile,
  batch: Candidate[],
  answer: unknown[],
  label: string,
  held: HeldNotes,
  prepared: PreparedScoring,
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
  holdBrokenNotes(rows, batch, held, metChecks(batch, scores), meetsStudyStage(prepared.candidate.resume.education));
  for (const row of rows) prepared.scored.set(row.job_id, row);
  const { saved, error } = await saveExisting(forEveryPosting(rows, prepared), deps);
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
      match_score: tieBroken(score.score, requirementsMet(score)),
      gemini_reasons: score.matches.map((match) => match.note.trim()).filter(Boolean),
      gemini_checks: score.checks.map((check) => check.note.trim()).filter(Boolean),
      scored_at: scoredAt,
    });
  }
  return [...rows.values()];
}

// The checks Gemini said are about a requirement their resume shows they meet, by job id, as they're saved.
export function metChecks(batch: Pick<Candidate, "id">[], scores: Score[]): Map<string, Set<string>> {
  const met = new Map<string, Set<string>>();
  for (const score of scores) {
    const job = batch[score.job];
    if (!job || met.has(job.id)) continue;
    met.set(job.id, new Set(score.checks.filter((check) => check.resume_shows === "yes").map((check) => withoutLabel(check.note.trim()))));
  }
  return met;
}

// The notes a run held back because they broke a rule, by job id: saved without them, then rewritten in one request.
type HeldNotes = Map<string, { row: MatchRow; job: string; ad: string; reasons: string[]; checks: string[]; broken: Map<string, string> }>;

// Strips labels from every note and takes out the ones that break a rule, keeping each row's notes in order so a
// rewritten note goes back where it was. A broken note is never saved as written: when it's the row's only match or
// only check, its closest acceptable version stands in until the rewrite is back, so no card is left without one.
export function holdBrokenNotes(
  rows: MatchRow[],
  batch: Pick<Candidate, "id" | "title" | "company_name" | "raw_data">[],
  held: HeldNotes,
  met: Map<string, Set<string>> = new Map(),
  meetsStudyYear = false,
): void {
  for (const row of rows) {
    const reasons = row.gemini_reasons.map(withoutLabel).filter(Boolean);
    const checks = row.gemini_checks.map(withoutLabel).filter(Boolean);
    const broken = new Map<string, string>();
    for (const note of reasons) {
      const problem = noteProblem(note);
      if (problem) broken.set(note, problem);
    }
    for (const note of checks) {
      const problem = checkProblem(note, met.get(row.job_id)?.has(note) ?? false, meetsStudyYear);
      if (problem && !broken.has(note)) broken.set(note, problem);
    }
    if (broken.size === 0) {
      row.gemini_reasons = reasons;
      row.gemini_checks = checks;
      continue;
    }
    row.gemini_reasons = keptNotes(reasons, broken, new Map());
    row.gemini_checks = keptNotes(checks, broken, new Map());
    const job = batch.find((j) => j.id === row.job_id);
    held.set(row.job_id, {
      row,
      job: job ? `${job.title} at ${job.company_name}` : "this job",
      ad: job ? scoringDescription(job.raw_data, REWRITE_AD_CHARS) : "",
      reasons,
      checks,
      broken,
    });
  }
}

// A list's notes with each broken one replaced by its rewrite, or left out when there's none. A list that would be left
// empty keeps the closest acceptable version of its first broken note instead.
function keptNotes(list: string[], broken: Map<string, string>, rewrites: Map<string, { text: string; usable: boolean }>): string[] {
  const kept = list.flatMap((note) => {
    if (!broken.has(note)) return [note];
    const rewrite = rewrites.get(note);
    return rewrite?.usable ? [rewrite.text] : [];
  });
  const first = list.find((note) => broken.has(note));
  if (kept.length > 0 || first === undefined) return kept;
  const attempt = rewrites.get(first)?.text;
  return [attempt ? closestAcceptable(attempt, first) : closestAcceptable(first)];
}

const RewriteSchema = z.object({ note: z.number().int().min(0), text: z.string() });

// One request rewrites every held note. A rewrite that still breaks a rule, or comes back empty, is dropped, and so is
// every held note when the request fails, except a row's last match or check, which keeps its closest acceptable version.
async function rewriteHeldNotes(
  userId: string,
  profile: Profile,
  prepared: PreparedScoring,
  held: HeldNotes,
  errors: string[],
  deps: typeof scoringDeps,
): Promise<ScoringOutcome | null> {
  const notes = [...held.values()].flatMap(({ job, ad, reasons, broken }) =>
    [...broken].map(([note, problem]) => ({ kind: reasons.includes(note) ? ("match" as const) : ("check" as const), job, ad, note, problem })),
  );
  const label = `user ${userId}: rewriting ${notes.length} notes`;
  const rewritten = new Map<string, { text: string; usable: boolean }>();
  try {
    const answer = await deps.generateStructured(
      z.array(z.unknown()),
      buildNoteRewriteInstruction(prepared.candidate),
      buildNoteRewriteRequest(notes),
      z.array(RewriteSchema),
    );
    for (const item of answer) {
      const parsed = RewriteSchema.safeParse(item);
      const original = parsed.success ? notes[parsed.data.note] : undefined;
      if (!parsed.success || !original || rewritten.has(original.note)) continue;
      const text = withoutLabel(parsed.data.text);
      const problem =
        original.kind === "check" ? checkProblem(text, false, meetsStudyStage(prepared.candidate.resume.education)) : noteProblem(text);
      if (text) rewritten.set(original.note, { text, usable: !problem });
    }
  } catch (err) {
    if (err instanceof GeminiDailyQuotaError) return "generation used up";
    errors.push(`${label}: ${errorMessage(err)}`);
    return null;
  }
  const usable = [...rewritten.values()].filter((rewrite) => rewrite.usable).length;
  console.log(`${label}: ${usable} rewritten, ${notes.length - usable} dropped or kept in their closest acceptable version`);
  if (rewritten.size === 0) return null;

  if (await profileChanged(userId, profile, deps)) return "profile changed";
  const rows = [...held.values()].flatMap(({ row, reasons, checks, broken }) => {
    const changed = [...broken.keys()].some((note) => rewritten.has(note));
    return changed ? [{ ...row, gemini_reasons: keptNotes(reasons, broken, rewritten), gemini_checks: keptNotes(checks, broken, rewritten) }] : [];
  });
  for (const row of rows) prepared.scored.set(row.job_id, row);
  const { error } = await saveExisting(forEveryPosting(rows, prepared), deps);
  if (error) errors.push(`${label}: saving rewritten notes failed: ${error}`);
  return null;
}
