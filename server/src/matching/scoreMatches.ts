import { z } from "zod";
import {
  claimRescoreRun,
  loadScoredMatches,
  loadStaleMatches,
  loadTitleCandidates,
  saveMatches,
  type ScoredMatch,
} from "../../../database/queries/matches.js";
import { loadExistingJobIds } from "../../../database/queries/jobs.js";
import { loadProfileForScoring as loadProfileRow, recordScoringOutcome } from "../../../database/queries/profiles.js";
import {
  buildNoteRewriteInstruction,
  buildNoteRewriteRequest,
  buildScoringInstruction,
  buildScoringRequest,
  meetsStudyStage,
  type CandidateContext,
} from "../ai/prompts/jobScoring.js";
import { scoringKey } from "./scoringKey.js";
import { checkProblem, closestAcceptable, MET_REQUIREMENT, missesRequiredExperience, noteProblem, withoutLabel } from "./noteRules.js";
import { matchedFieldsChanged, roleTitles, rolesChanged } from "../resumes/confirmProfile.js";
import { describeSelection, MATCH_CUTOFF, MIN_CANDIDATES, selectCandidates, titleShares } from "./selectCandidates.js";
import { embedTitles } from "../ai/embeddings/embeddings.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { GeminiDailyQuotaError } from "../ai/llm/client/errors.js";
import { generateStructured } from "../ai/llm/structured.js";
import { generationPausedUntil } from "../ai/llm/client/generate.js";
import { scoringDescription } from "../jobs/ingest/adSections.js";
import { LEVELS, type ResumeProfile } from "../resumes/profile.js";
import { numberSettings } from "../shared/env.js";
import { errorMessage } from "../shared/errors.js";
import { retrySave, saveFailed } from "../shared/retrySave.js";
import { SCHEDULE_TIME_ZONE } from "../worker/queues.js";

// Jobs per Gemini scoring request. A run sends as many as its candidates need: postings that share a scoring key are
// scored once.
const SCORING_BATCH_SIZE = 50;
const REWRITE_AD_CHARS = 700; // of each job's ad, sent with its notes to be rewritten
// On-demand runs a user gets each day that re-score matches made stale by their edits; the nightly run finishes the rest.
export const MAX_RESCORE_RUNS_PER_DAY = 3;

export interface Candidate {
  id: string;
  title: string;
  company_name: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  raw_data: unknown;
  similarity?: number; // of its title to the user's title that found it
  matched_title?: string | null; // the user's normalised title that found it: null for a match from before it was kept
  scoring_key?: string; // worked out from the job when not given
  previous_score?: number; // a stale match's score, re-scored in place
}

// Gemini structure for output: each note with what it says about the job's stated requirements, for the tie-break
// and for holding back a check about a requirement they already meet.
const RESUME_SHOWS = ["no", "partly", "not stated", "yes"] as const;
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
  return (
    score.matches.filter((match) => match.meets_requirement).length + score.checks.filter((check) => check.resume_shows === "yes").length
  );
}

// Job matches structure that is saved to job_matches
interface MatchRow {
  user_id: string;
  job_id: string;
  match_score: number;
  gemini_reasons: string[];
  gemini_checks: string[];
  scored_at: string;
  profile_hash: string | null;
  matched_title: string | null;
}

// User's profile (zod is for anything we didn't create and any data that needs validation). The education, experience
// and projects are the ones the user confirmed or edited, which scoring uses instead of the raw resume parse.
const ProfileSchema = z.object({
  wanted_roles: z.array(z.string()).min(1),
  city: z.string().nullable(),
  state: z.string().nullable(),
  level: z.enum(LEVELS),
  education: z
    .array(z.string())
    .nullish()
    .transform((value) => value ?? null),
  experience: z
    .array(
      z.object({
        title: z.string(),
        company: z.string().nullable(),
        start: z.string().nullable(),
        end: z.string().nullable(),
        highlights: z.array(z.string()),
      }),
    )
    .nullish()
    .transform((value) => value ?? null),
  projects: z
    .array(z.object({ name: z.string(), description: z.string(), tools: z.array(z.string()) }))
    .nullish()
    .transform((value) => value ?? null),
  profile_hash: z
    .string()
    .nullish()
    .transform((value) => value ?? null),
});
type Profile = z.infer<typeof ProfileSchema>;

// Database and Gemini calls, passed in so tests can run without them.
export const scoringDeps = {
  loadProfile: loadProfileRow,
  loadLatestResumeProfile,
  embedTitles: (titles: string[]) => embedTitles(titles),
  loadTitleCandidates,
  loadStaleMatches,
  claimRescoreRun,
  recordScoringOutcome,
  saveMatches,
  loadExistingJobIds,
  loadScoredMatches,
  generateStructured,
  generationPausedUntil,
};

// How a run ended, for the nightly log: "nothing to score" is a user not ready to score (no confirmed profile, parsed
// resume or mapped role), "nothing new" one whose candidates have all been scored, "generation used up" one left for
// the next run because the day's generation quota or budget ran out.
type ScoringOutcome = "scored" | "nothing to score" | "nothing new" | "profile changed" | "generation used up";

interface ScoringResult {
  outcome: ScoringOutcome;
  errors: string[];
}

// onDemand: a run the user's save queued, which counts towards MAX_RESCORE_RUNS_PER_DAY when it re-scores.
// concurrency: scoring requests sent at once, SCORING_CONCURRENCY unless given.
interface ScoringOptions {
  onDemand?: boolean;
  now?: Date;
  concurrency?: number;
}

// Scores the user's next candidate jobs and saves them to job_matches, which Realtime pushes to their feed.
// Then records whether the run finished without errors, so their next save can try again if it didn't.
export async function scoreMatches(userId: string, deps = scoringDeps, options: ScoringOptions = {}): Promise<ScoringResult> {
  let result: ScoringResult | undefined;
  try {
    result = await runScoring(userId, deps, options);
    return result;
  } finally {
    // A run that stopped for a changed profile hands over to the run that change queued.
    if (result?.outcome !== "profile changed") {
      const ok = result !== undefined && (result.outcome === "scored" || result.outcome === "nothing new") && result.errors.length === 0;
      await deps.recordScoringOutcome(userId, ok).catch((err) => console.error(`user ${userId}: ${errorMessage(err)}`));
    }
  }
}

async function runScoring(userId: string, deps: typeof scoringDeps, options: ScoringOptions): Promise<ScoringResult> {
  const errors: string[] = [];
  if (deps.generationPausedUntil() !== null) {
    console.log(`user ${userId}: generation is used up for the day, scoring waits for the next run`);
    return { outcome: "generation used up", errors };
  }
  const prepared = await prepareScoring(userId, errors, deps, options);
  if (typeof prepared === "string") return { outcome: prepared, errors };
  const { profile, jobs, instruction } = prepared;

  const held: HeldNotes = new Map();
  let saved = 0;
  let outcome = "scored" as ScoringOutcome;
  const copied = await saveCopiedRows(userId, prepared, deps);
  if (typeof copied === "string") errors.push(copied);
  else saved += copied;
  // Batches go to Gemini a few at once, each saved as it's answered, so the feed fills in as they land. A changed
  // profile or a used-up quota stops batches not started yet.
  const batches = Array.from({ length: Math.ceil(jobs.length / SCORING_BATCH_SIZE) }, (_, i) =>
    jobs.slice(i * SCORING_BATCH_SIZE, (i + 1) * SCORING_BATCH_SIZE),
  );
  let stopped = null as "profile changed" | null;
  await inParallel(batches, options.concurrency ?? numberSettings.scoringConcurrency(), async (batch, i) => {
    if (stopped || outcome !== "scored") return;
    const label = `user ${userId}: scoring batch ${i + 1}`;
    try {
      if (await profileChanged(userId, profile, deps)) {
        console.log(`${label}: profile changed before scoring, stopping`);
        stopped = "profile changed";
        return;
      }
      const answer = await deps.generateStructured(
        z.array(z.unknown()),
        instruction,
        buildScoringRequest(batch.map((job) => toScoringJob(job, profile.wanted_roles))),
        z.array(ScoreSchema),
      );
      const result = await saveScores(userId, profile, batch, answer, label, held, prepared, deps);
      if (result === "profile changed") stopped = result;
      else if (typeof result === "string") errors.push(result);
      else saved += result;
    } catch (err) {
      // The rest are scored on a later run, once the quota resets.
      if (err instanceof GeminiDailyQuotaError) outcome = "generation used up";
      else errors.push(`${label}: ${errorMessage(err)}`);
    }
  });
  if (stopped) return { outcome: stopped, errors };
  console.log(`user ${userId}: graded ${saved}/${prepared.postings} candidate jobs, ${prepared.summary}`);
  if (held.size > 0 && outcome === "scored") {
    const rewriteOutcome = await rewriteHeldNotes(userId, profile, prepared, held, errors, deps);
    if (rewriteOutcome) outcome = rewriteOutcome;
  }
  return { outcome, errors };
}

// Runs work on every item, at most limit at once, in order of starting.
async function inParallel<T>(items: T[], limit: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      await work(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker));
}

interface PreparedScoring {
  profile: Profile;
  candidate: CandidateContext;
  jobs: Candidate[]; // one posting per scoring key Gemini scores, in key order
  postingsByJob: Map<string, Candidate[]>; // each of those postings' scoring key's postings
  copied: Map<string, { match: ScoredMatch; postings: Candidate[] }>; // scoring key -> the user's match with it, and its postings here
  postings: number;
  instruction: string;
  summary: string; // how the candidates were found, for the log
}

// Loads what a run scores with and picks its candidate jobs, or says why there's nothing to send Gemini.
async function prepareScoring(
  userId: string,
  errors: string[],
  deps: typeof scoringDeps,
  options: ScoringOptions = {},
): Promise<PreparedScoring | "nothing to score" | "nothing new"> {
  const profile = await loadProfile(userId, deps);
  if (!profile) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return "nothing to score";
  }
  // The resume adds its summary and skills, when there is one: a profile filled in by hand has neither.
  const parsed = await deps.loadLatestResumeProfile(userId);
  const resume = candidateDetails(profile, parsed);
  if (!resume) {
    console.log(`user ${userId}: no confirmed details, nothing to score`);
    return "nothing to score";
  }

  // Each title is embedded when the profile is saved, so this is normally a lookup only.
  const titles = roleTitles(profile.wanted_roles);
  try {
    const embedded = await deps.embedTitles(titles);
    errors.push(...embedded.errors.map((error) => `embedding their titles failed: ${error}`));
  } catch (err) {
    errors.push(`embedding their titles failed: ${errorMessage(err)}`);
  }
  // Stale matches go first, so they're scored before new jobs.
  const stale = await staleCandidates(userId, errors, deps, options);
  // Each title's jobs load at once; merging them below keeps a job two titles found once, so it's graded once.
  const byTitle = new Map<string, (Candidate & { similarity: number })[]>();
  const loaded = await Promise.all(
    [...titleShares(titles, MIN_CANDIDATES)].map(async ([title, share]) => {
      try {
        return [
          title,
          (await deps.loadTitleCandidates(userId, title, MATCH_CUTOFF, share)) as (Candidate & { similarity: number })[],
        ] as const;
      } catch (err) {
        errors.push(`loading candidates for "${title}" failed: ${errorMessage(err)}`);
        return null;
      }
    }),
  );
  for (const entry of loaded) if (entry) byTitle.set(entry[0], entry[1]);
  const selection = selectCandidates(byTitle);
  const found: Candidate[] = [...stale, ...selection.jobs];

  // title_candidates leaves out jobs already in job_matches, so a user with none left costs no Gemini request.
  if (found.length === 0) {
    console.log(`user ${userId}: no new candidate jobs (${describeSelection(selection)})`);
    return "nothing new";
  }

  // Each job is scored against the title that found it, given with the job, not against every title they want.
  const candidate = { resume, level: profile.level };
  const groups = groupByScoringKey(found);
  const scored = await scoredKeys(userId, groups, profile.profile_hash, errors, deps);
  const toScore = [...groups].filter(([key]) => !scored.has(key)).sort(byPreviousScoreThenKey);
  const instruction = buildScoringInstruction(candidate);
  const postings = [...groups.values()].reduce((sum, group) => sum + group.length, 0);
  return {
    profile,
    candidate,
    jobs: toScore.map(([, group]) => group[0]!),
    postingsByJob: new Map(toScore.map(([, group]) => [group[0]!.id, group])),
    copied: new Map([...scored].map(([key, match]) => [key, { match, postings: groups.get(key)! }])),
    postings,
    instruction,
    summary: `${stale.length} stale, ${describeSelection(selection)}, ${groups.size} scoring keys, ${scored.size} copied from their matches`,
  };
}

// The user's stale matches as candidates, highest previous score first: none when loading them fails, or when an
// on-demand run would go past the day's MAX_RESCORE_RUNS_PER_DAY.
async function staleCandidates(userId: string, errors: string[], deps: typeof scoringDeps, options: ScoringOptions): Promise<Candidate[]> {
  try {
    const rows = (await deps.loadStaleMatches(userId)) as (Candidate & { previous_score: number })[];
    if (rows.length === 0 || !options.onDemand) return rows;
    if (await deps.claimRescoreRun(userId, scheduleDay(options.now ?? new Date()), MAX_RESCORE_RUNS_PER_DAY)) return rows;
    console.log(
      `user ${userId}: ${MAX_RESCORE_RUNS_PER_DAY} re-scoring runs today, ${rows.length}+ stale matches wait for the nightly run`,
    );
    return [];
  } catch (err) {
    errors.push(`loading stale matches failed: ${errorMessage(err)}`);
    return [];
  }
}

// The date in the schedule's time zone, as YYYY-MM-DD.
function scheduleDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: SCHEDULE_TIME_ZONE }).format(now);
}

// Stale scoring keys first, highest previous score first, then the rest in key order.
function byPreviousScoreThenKey([a, groupA]: [string, Candidate[]], [b, groupB]: [string, Candidate[]]): number {
  const previous = (group: Candidate[]) => Math.max(-1, ...group.map((job) => job.previous_score ?? -1));
  return previous(groupB) - previous(groupA) || (a < b ? -1 : 1);
}

// The candidates by scoring key, in the order they were found, up to limit keys. Each key's postings are in job id
// order, so the first is the one sent to Gemini.
export function groupByScoringKey(candidates: Candidate[], limit = Infinity): Map<string, Candidate[]> {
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

// The user's match for each of these scoring keys, from a posting scored before. Of several, the latest scored.
async function scoredKeys(
  userId: string,
  groups: Map<string, Candidate[]>,
  profileHash: string | null,
  errors: string[],
  deps: typeof scoringDeps,
): Promise<Map<string, ScoredMatch>> {
  let matches: ScoredMatch[];
  try {
    matches = await deps.loadScoredMatches(
      userId,
      [...groups.values()].map((group) => group[0]!.company_name),
    );
  } catch (err) {
    errors.push(`loading scored matches failed: ${errorMessage(err)}`);
    return new Map();
  }
  const found = new Map<string, ScoredMatch>();
  for (const match of matches) {
    // A stale match was scored with other details, so it's no score to copy.
    if ((match.profile_hash ?? null) !== profileHash) continue;
    const key = scoringKey(match);
    const kept = found.get(key);
    if (!groups.has(key)) continue;
    const newer = kept ? Date.parse(match.scored_at) - Date.parse(kept.scored_at) : 1;
    if (newer < 0 || (newer === 0 && kept!.job_id < match.job_id)) continue;
    found.set(key, match);
  }
  return found;
}

// Saves the copied score and notes for every posting of a scoring key the user has a match for. The number saved,
// or why none were.
async function saveCopiedRows(userId: string, prepared: PreparedScoring, deps: typeof scoringDeps): Promise<number | string> {
  const scoredAt = new Date().toISOString();
  const rows = [...prepared.copied.values()].flatMap(({ match, postings }) =>
    postings.map((job) => ({
      user_id: userId,
      job_id: job.id,
      match_score: match.match_score,
      gemini_reasons: match.gemini_reasons,
      gemini_checks: match.gemini_checks,
      scored_at: scoredAt,
      profile_hash: prepared.profile.profile_hash,
      matched_title: job.matched_title ?? null,
    })),
  );
  if (rows.length === 0) return 0;
  const { saved, error } = await saveExisting(rows, deps);
  return error ? `user ${userId}: saving copied scores failed: ${error}` : saved;
}

// A row for every posting that shares the scored job's scoring key.
function forEveryPosting(rows: MatchRow[], prepared: PreparedScoring): MatchRow[] {
  return rows.flatMap((row) =>
    (prepared.postingsByJob.get(row.job_id) ?? [{ id: row.job_id }]).map((job: Pick<Candidate, "id" | "matched_title">) => ({
      ...row,
      job_id: job.id,
      matched_title: job.matched_title ?? row.matched_title,
    })),
  );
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
  if (dropped > 0) console.warn(`${label}: dropped ${dropped} of ${answer.length} invalid scores`);

  // The user changed their roles or level while Gemini was scoring so the run stops and that run takes over.
  if (await profileChanged(userId, profile, deps)) {
    console.log(`${label}: profile changed during scoring, stopping`);
    return "profile changed";
  }

  const meetsStudyYear = meetsStudyStage(prepared.candidate.resume.education);
  const rows = toMatchRows(userId, batch, scores, new Date().toISOString(), meetsStudyYear, profile.profile_hash);
  if (rows.length < batch.length)
    console.warn(`${label}: Gemini scored ${rows.length} of ${batch.length} jobs, the rest wait for the next run`);
  holdBrokenNotes(rows, batch, held, metChecks(batch, scores), meetsStudyYear);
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

// The candidate scoring describes: the profile's confirmed details, with the parse's summary and skills. Null for a
// profile confirmed before it had details and with no parsed resume to take them from.
export function candidateDetails(profile: Omit<Profile, "profile_hash">, parsed: ResumeProfile | null): ResumeProfile | null {
  const confirmed = profile.education !== null && profile.experience !== null && profile.projects !== null;
  if (!confirmed && !parsed) return null;
  return {
    summary: parsed?.summary ?? "",
    city: profile.city,
    state: profile.state,
    level: profile.level,
    years_experience: parsed?.years_experience ?? null,
    suggested_roles: parsed?.suggested_roles ?? profile.wanted_roles,
    skills: parsed?.skills ?? [],
    experience: profile.experience ?? parsed?.experience ?? [],
    education: profile.education ?? parsed?.education ?? [],
    projects: profile.projects ?? parsed?.projects ?? [],
  };
}

async function loadProfile(userId: string, deps: typeof scoringDeps): Promise<Profile | null> {
  const parsed = ProfileSchema.safeParse(await deps.loadProfile(userId));
  return parsed.success ? parsed.data : null;
}

async function profileChanged(userId: string, scoredFor: Profile, deps: typeof scoringDeps): Promise<boolean> {
  const current = await loadProfile(userId, deps);
  return !current || matchedFieldsChanged(scoredFor, current) || rolesChanged(scoredFor, current);
}

// A match kept from before matched_title was stored is scored against every title they want, as it was then.
function toScoringJob(job: Candidate, wantedRoles: string[]) {
  return {
    title: job.title,
    company: job.company_name,
    wants: job.matched_title ? [job.matched_title] : wantedRoles,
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
  batch: Pick<Candidate, "id" | "matched_title">[],
  scores: Score[],
  scoredAt: string,
  meetsStudyYear = false,
  profileHash: string | null = null,
): MatchRow[] {
  const rows = new Map<string, MatchRow>();
  for (const score of scores) {
    const job = batch[score.job];
    if (!job || rows.has(job.id)) continue;
    rows.set(job.id, {
      user_id: userId,
      job_id: job.id,
      match_score: cappedScore(score, meetsStudyYear),
      gemini_reasons: score.matches.map((match) => match.note.trim()).filter(Boolean),
      gemini_checks: score.checks.map((check) => check.note.trim()).filter(Boolean),
      scored_at: scoredAt,
      profile_hash: profileHash,
      matched_title: job.matched_title ?? null,
    });
  }
  return [...rows.values()];
}

const MISSING_EXPERIENCE_CAP = 70;

function cappedScore(score: Pick<Score, "score" | "matches" | "checks">, meetsStudyYear: boolean): number {
  const scored = tieBroken(score.score, requirementsMet(score));
  const missing = score.checks.some(
    (check) => check.resume_shows !== "yes" && missesRequiredExperience(withoutLabel(check.note.trim()), meetsStudyYear),
  );
  return missing ? Math.min(scored, MISSING_EXPERIENCE_CAP) : scored;
}

// The checks Gemini said are about a requirement their resume shows they meet, by job id, as they're saved.
function metChecks(batch: Pick<Candidate, "id">[], scores: Score[]): Map<string, Set<string>> {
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
function holdBrokenNotes(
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
// empty keeps the closest acceptable version of its first broken note instead, unless that note is a requirement they
// meet: no check at all is better than one telling them to check something they have.
function keptNotes(list: string[], broken: Map<string, string>, rewrites: Map<string, { text: string; usable: boolean }>): string[] {
  const kept = list.flatMap((note) => {
    if (!broken.has(note)) return [note];
    const rewrite = rewrites.get(note);
    return rewrite?.usable ? [rewrite.text] : [];
  });
  const first = list.find((note) => broken.has(note) && broken.get(note) !== MET_REQUIREMENT);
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
    [...broken].map(([note, problem]) => ({
      kind: reasons.includes(note) ? ("match" as const) : ("check" as const),
      job,
      ad,
      note,
      problem,
    })),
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
  if (rewritten.size === 0) return null;

  if (await profileChanged(userId, profile, deps)) return "profile changed";
  const rows = [...held.values()].flatMap(({ row, reasons, checks, broken }) => {
    const changed = [...broken.keys()].some((note) => rewritten.has(note));
    return changed
      ? [{ ...row, gemini_reasons: keptNotes(reasons, broken, rewritten), gemini_checks: keptNotes(checks, broken, rewritten) }]
      : [];
  });
  const { error } = await saveExisting(forEveryPosting(rows, prepared), deps);
  if (error) errors.push(`${label}: saving rewritten notes failed: ${error}`);
  return null;
}
