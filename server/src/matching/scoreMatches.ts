import { loadExistingJobIds } from "../../../database/queries/jobs.js";
import { deleteUnappliedMatches, loadUserMatches, saveMatches, type SavedMatch } from "../../../database/queries/matches.js";
import {
  loadProfileForScoring,
  recordScoringOutcome,
  saveProfileEmbedding,
  saveShortlistSize,
} from "../../../database/queries/profiles.js";
import { getSetting, MATCH_FORMULA } from "../../../database/queries/settings.js";
import { embedProfile, embedTitles } from "../ai/embeddings/embeddings.js";
import { readJobFacts } from "../jobs/ingest/jobFacts.js";
import { roleTitles } from "../resumes/confirmProfile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { queryInParallel } from "../shared/database.js";
import { errorMessage } from "../shared/errors.js";
import { retrySave, saveFailed } from "../shared/retrySave.js";
import { candidateFacts, checkFacts, type CandidateFacts } from "./factChecks.js";
import { largestRaise, matchScore, readMatchFormula, unroundedScore, type MatchFormula } from "./matchFormula.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema } from "./profileText.js";
import { FILL_POOL, loadShortlist, type FillCandidate, type Shortlist, type ShortlistArgs, type ShortlistedJob } from "./shortlist.js";

const SAVE_BATCH_SIZE = 500; // matches saved at once
const FILL_ATTEMPTS = 3; // shortlist loads with a larger fill pool, each 8 times the last, before taking the best found

// A match as saved to job_matches. applied_at is left as it is.
interface MatchRow {
  user_id: string;
  job_id: string;
  match_score: number;
  matched_title: string | null;
  profile_hash: string | null;
  scored_at: string;
}

// Database and embedding calls, passed in so tests can run without them. Grading itself calls no AI: the only
// requests a run makes embed the user's profile and titles when they're new.
export const scoringDeps = {
  loadProfile: loadProfileForScoring,
  loadLatestResumeProfile,
  embedProfile: (text: string) => embedProfile(text),
  saveProfileEmbedding,
  embedTitles: (titles: string[]) => embedTitles(titles),
  loadFormula: () => getSetting<unknown>(MATCH_FORMULA),
  loadShortlist: (args: ShortlistArgs) => loadShortlist({ query: queryInParallel }, args),
  loadUserMatches,
  saveShortlistSize,
  saveMatches,
  deleteUnappliedMatches,
  loadExistingJobIds,
  recordScoringOutcome,
};

// How a run ended, for the log: "nothing to score" is a user without a confirmed profile, "nothing new" one whose
// matches already have the grades this run gives them.
type ScoringOutcome = "scored" | "nothing to score" | "nothing new";

interface ScoringResult {
  outcome: ScoringOutcome;
  graded: number; // jobs on the shortlist, each graded
  saved: number; // matches new or graded differently, saved
  removed: number; // matches no longer on the shortlist, deleted
  errors: string[];
}

// Grades every job on the user's shortlist (shortlist.ts), and the jobs they applied to, with the roles' best titles
// and the ads' ranks as they stand now, and saves to job_matches (which Realtime pushes to their feed) each match
// that's new or graded differently. Matches no longer on the shortlist go, unless they applied. Then records whether
// the run finished without errors, so their next save can try again if it didn't.
export async function scoreMatches(userId: string, deps = scoringDeps, { now = new Date() }: { now?: Date } = {}): Promise<ScoringResult> {
  let result: ScoringResult | undefined;
  try {
    result = await runScoring(userId, deps, now);
    return result;
  } finally {
    const ok = result !== undefined && result.outcome !== "nothing to score" && result.errors.length === 0;
    await deps.recordScoringOutcome(userId, ok).catch((err) => console.error(`user ${userId}: ${errorMessage(err)}`));
  }
}

async function runScoring(userId: string, deps: typeof scoringDeps, now: Date): Promise<ScoringResult> {
  const errors: string[] = [];
  const done = (outcome: ScoringOutcome, graded = 0, saved = 0, removed = 0) => ({ outcome, graded, saved, removed, errors });
  const [loaded, parsed, formula] = await Promise.all([
    deps.loadProfile(userId),
    deps.loadLatestResumeProfile(userId).catch((err) => {
      errors.push(`loading their resume failed: ${errorMessage(err)}`);
      return null;
    }),
    deps.loadFormula().then(readMatchFormula, (err) => {
      errors.push(`loading the formula failed: ${errorMessage(err)}`);
      return readMatchFormula(null);
    }),
  ]);
  const profile = ScoringProfileSchema.safeParse(loaded);
  if (!profile.success) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return done("nothing to score");
  }
  const details = profileDetails(profile.data, parsed);
  const titles = roleTitles(profile.data.wanted_roles);
  // Each title is embedded when the profile is saved, so this is normally a lookup only.
  const [hash] = await Promise.all([
    embeddedProfileHash(userId, profileText(details), profile.data.profile_hash, errors, deps),
    deps.embedTitles(titles).then(
      (embedded) => errors.push(...embedded.errors.map((error) => `embedding their titles failed: ${error}`)),
      (err) => errors.push(`embedding their titles failed: ${errorMessage(err)}`),
    ),
  ]);

  const candidate = candidateFacts(details);
  let shortlist: Shortlist;
  let filled: ShortlistedJob[];
  let saved: Map<string, SavedMatch>;
  try {
    // Without the profile's embedding of its current text, no job's ad counts: they're graded as if none had one.
    const load = (fillPool: number) => deps.loadShortlist({ userId, roles: titles, useProfile: hash !== null, formula, fillPool });
    [shortlist, saved] = await Promise.all([
      load(FILL_POOL),
      deps.loadUserMatches(userId).then((matches) => new Map(matches.map((match) => [match.job_id, match]))),
    ]);
    let picked = pickFill(shortlist, formula, candidate, now);
    for (let attempt = 1, pool = FILL_POOL * 8; !picked.exact && attempt < FILL_ATTEMPTS; attempt++, pool *= 8) {
      shortlist = await load(pool);
      picked = pickFill(shortlist, formula, candidate, now);
    }
    filled = picked.jobs;
  } catch (err) {
    errors.push(`loading their shortlist failed: ${errorMessage(err)}`);
    return done("scored");
  }
  const listedJobs = [...shortlist.jobs, ...filled];
  try {
    await deps.saveShortlistSize(userId, listedJobs.length);
  } catch (err) {
    errors.push(errorMessage(err));
  }

  const rows = gradedRows(userId, listedJobs, formula, candidate, hash, now);
  const changed = rows.filter((row) => {
    const match = saved.get(row.job_id);
    return (
      !match ||
      match.match_score !== row.match_score ||
      match.matched_title !== row.matched_title ||
      match.profile_hash !== row.profile_hash
    );
  });
  const listed = new Set(rows.map((row) => row.job_id));
  const gone = [...saved.values()].filter((match) => match.applied_at === null && !listed.has(match.job_id)).map((match) => match.job_id);
  const summary = `${describeShortlist(shortlist, filled.length)}; ${changed.length} new or changed, ${gone.length} off the shortlist`;
  if (changed.length === 0 && gone.length === 0) {
    console.log(`user ${userId}: nothing new, ${summary}`);
    return done("nothing new", rows.length);
  }

  let savedCount = 0;
  for (let start = 0; start < changed.length; start += SAVE_BATCH_SIZE) {
    const { saved: count, error } = await saveExisting(changed.slice(start, start + SAVE_BATCH_SIZE), deps);
    if (error) errors.push(`saving matches ${start + 1}-${Math.min(start + SAVE_BATCH_SIZE, changed.length)} failed: ${error}`);
    savedCount += count;
  }
  let removed = 0;
  if (gone.length > 0) {
    try {
      await deps.deleteUnappliedMatches(userId, gone);
      removed = gone.length;
    } catch (err) {
      errors.push(`deleting matches off the shortlist failed: ${errorMessage(err)}`);
    }
  }
  console.log(`user ${userId}: saved ${savedCount}/${changed.length}, removed ${removed}, ${summary}`);
  return done("scored", rows.length, savedCount, removed);
}

// One line for a run's log: each role's best title and cutoff, the resume anchors, and how each route filled the list.
export function describeShortlist({ stats, jobs }: Shortlist, filled: number): string {
  const n = (value: number | null) => (value === null ? "none" : value.toFixed(3));
  const roles = stats.roles.map((role) => `"${role.title}" best ${n(role.best)} cutoff ${n(role.cutoff)}`).join(", ");
  const byTitle = jobs.filter((job) => job.by_title).length;
  const byResume = jobs.filter((job) => job.by_resume && !job.by_title).length;
  return (
    `${jobs.length + filled} shortlisted (${byTitle} by title, ${byResume} by resume only, ${filled} to reach the minimum, ` +
    `${jobs.length - byTitle - byResume} applied); ${roles || "no roles"}; ${stats.ads} ads, resume fits from ${n(stats.resumeLow)} to ${n(stats.resumeHigh)}`
  );
}

// The open jobs that fill the places the minimum shortlist still needs: the best by score, those with ads first, and
// whether they're surely the best (false when a job past the candidates loaded could still score higher).
export function pickFill(
  { stats, fill, fillLimit }: Shortlist,
  formula: MatchFormula,
  candidate: CandidateFacts,
  now: Date,
): { jobs: FillCandidate[]; exact: boolean } {
  if (stats.toFill <= 0 || fill.length === 0) return { jobs: [], exact: true };
  const scored = fill.map((job) => ({
    job,
    score: unroundedScore(
      formula,
      { titleFit: job.title_fit, resumeFit: job.resume_fit },
      checkFacts(readJobFacts(job.facts), candidate, now),
    ),
  }));
  scored.sort((a, b) => Number(b.job.has_ad) - Number(a.job.has_ad) || b.score - a.score || (a.job.job_id < b.job.job_id ? 1 : -1));
  const picked = scored.slice(0, stats.toFill);
  const last = fill.at(-1)!;
  const worst = picked.at(-1)!;
  const exact =
    fill.length < fillLimit ||
    (worst.job.has_ad && !last.has_ad) ||
    (worst.job.has_ad === last.has_ad && worst.score > last.base + largestRaise(formula));
  return { jobs: picked.map((p) => p.job), exact };
}

// The profile's hash when its saved embedding is of its current text, embedding it first when it's new. Null when it
// couldn't be embedded.
async function embeddedProfileHash(
  userId: string,
  text: string,
  saved: string | null,
  errors: string[],
  deps: typeof scoringDeps,
): Promise<string | null> {
  const hash = profileHash(text);
  if (hash === saved) return hash;
  try {
    await deps.saveProfileEmbedding(userId, await deps.embedProfile(text), hash);
    return hash;
  } catch (err) {
    errors.push(`embedding their profile failed: ${errorMessage(err)}`);
    return null;
  }
}

export function gradedRows(
  userId: string,
  jobs: ShortlistedJob[],
  formula: MatchFormula,
  candidate: CandidateFacts,
  hash: string | null,
  now: Date,
): MatchRow[] {
  const scoredAt = now.toISOString();
  return jobs.map((job) => ({
    user_id: userId,
    job_id: job.job_id,
    match_score: matchScore(
      formula,
      { titleFit: job.title_fit, resumeFit: job.resume_fit },
      checkFacts(readJobFacts(job.facts), candidate, now),
    ),
    matched_title: job.matched_title,
    profile_hash: hash,
    scored_at: scoredAt,
  }));
}

// Saves rows, leaving out any whose job was deleted while the run graded it. How many were saved, or why none were.
async function saveExisting(rows: MatchRow[], deps: typeof scoringDeps): Promise<{ saved: number; error: string | null }> {
  if (rows.length === 0) return { saved: 0, error: null };
  const saveError = await retrySave(() => deps.saveMatches(rows), saveFailed);
  if (!saveError) return { saved: rows.length, error: null };
  if (!/foreign key/i.test(saveError)) return { saved: 0, error: saveError };
  const existing = await retrySave(() => deps.loadExistingJobIds(rows.map((row) => row.job_id)));
  const kept = rows.filter((row) => existing.has(row.job_id));
  const error = kept.length > 0 ? await retrySave(() => deps.saveMatches(kept), saveFailed) : null;
  return { saved: error ? 0 : kept.length, error };
}
