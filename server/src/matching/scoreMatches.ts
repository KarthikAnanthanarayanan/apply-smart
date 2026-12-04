import { loadExistingJobIds } from "../../../database/queries/jobs.js";
import { deleteUnappliedMatches, loadUserMatches, saveMatches, type SavedMatch } from "../../../database/queries/matches.js";
import { loadProfileForScoring, saveProfileEmbedding, saveShortlistSize } from "../../../database/queries/profiles.js";
import { getSetting, MATCH_FORMULA } from "../../../database/queries/settings.js";
import { embedProfile, embedRoleSummaries, embedTitles } from "../ai/embeddings/embeddings.js";
import { readJobFacts } from "../jobs/ingest/jobFacts.js";
import { roleTitles } from "../resumes/confirmProfile.js";
import { LEVELS } from "../resumes/profile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { queryInParallel } from "../shared/database.js";
import { errorMessage } from "../shared/errors.js";
import { retrySave, saveFailed } from "../shared/retrySave.js";
import { candidateFacts, checkFacts, type CandidateFacts } from "./factChecks.js";
import { matchScore, readMatchFormula, type MatchFormula } from "./matchFormula.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema } from "./profileText.js";
import { loadShortlist, type Shortlist, type ShortlistArgs, type ShortlistedJob } from "./shortlist.js";
import { roleSignals } from "./signals.js";

const SAVE_BATCH_SIZE = 500; // matches saved at once

// A match as saved to job_matches. applied_at is left as it is.
interface MatchRow {
  user_id: string;
  job_id: string;
  match_score: number;
  scored_at: string;
}

// Database and embedding calls, passed in so tests can run without them. Grading itself calls no AI: the only
// requests a run makes embed the user's profile, titles and role summaries when they're new.
export const scoringDeps = {
  loadProfile: loadProfileForScoring,
  loadLatestResumeProfile,
  embedProfile: (text: string) => embedProfile(text),
  saveProfileEmbedding,
  embedTitles: (titles: string[]) => embedTitles(titles),
  embedRoleSummaries: (summaries: string[]) => embedRoleSummaries(summaries),
  loadFormula: () => getSetting<unknown>(MATCH_FORMULA),
  loadShortlist: (args: ShortlistArgs) => loadShortlist({ query: queryInParallel }, args),
  loadUserMatches,
  saveShortlistSize,
  saveMatches,
  deleteUnappliedMatches,
  loadExistingJobIds,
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

// Grades every job on the user's Yours list (the open jobs the model rates highest for them, shortlist.ts), and the
// jobs they applied to, as every open job stands now, and saves to job_matches (which Realtime pushes to their feed)
// each match that's new or graded differently. Matches no longer on the list go, unless they applied. A run with
// errors fails its queue job (worker/index.ts), so their next save tries again.
export async function scoreMatches(userId: string, deps = scoringDeps, { now = new Date() }: { now?: Date } = {}): Promise<ScoringResult> {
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
  const candidate = candidateFacts(details);
  const signals = roleSignals(titles, candidate.level, candidate.credentials);
  // Each title is embedded when the profile is saved, and each role summary on the first run with it, so these are
  // normally lookups only.
  const [hash] = await Promise.all([
    embeddedProfileHash(userId, profileText(details), profile.data.profile_hash, errors, deps),
    deps.embedTitles(titles).then(
      (embedded) => errors.push(...embedded.errors.map((error) => `embedding their titles failed: ${error}`)),
      (err) => errors.push(`embedding their titles failed: ${errorMessage(err)}`),
    ),
    deps.embedRoleSummaries(signals.map((role) => role.summary)).then(
      (embedded) => errors.push(...embedded.errors.map((error) => `embedding their role summaries failed: ${error}`)),
      (err) => errors.push(`embedding their role summaries failed: ${errorMessage(err)}`),
    ),
  ]);

  let shortlist: Shortlist;
  let saved: Map<string, SavedMatch>;
  try {
    // Without the profile's embedding of its current text, no job's ad counts: every fitZ is 0.
    [shortlist, saved] = await Promise.all([
      deps.loadShortlist({ userId, roles: titles, signals, useProfile: hash !== null, levelAt: LEVELS.indexOf(candidate.level), formula }),
      deps.loadUserMatches(userId).then((matches) => new Map(matches.map((match) => [match.job_id, match]))),
    ]);
  } catch (err) {
    errors.push(`loading their shortlist failed: ${errorMessage(err)}`);
    return done("scored");
  }
  const listedJobs = shortlist.jobs;
  try {
    await deps.saveShortlistSize(userId, listedJobs.length);
  } catch (err) {
    errors.push(errorMessage(err));
  }

  const rows = gradedRows(userId, listedJobs, formula, candidate, now);
  const changed = rows.filter((row) => {
    const match = saved.get(row.job_id);
    return !match || match.match_score !== row.match_score;
  });
  const listed = new Set(rows.map((row) => row.job_id));
  const gone = [...saved.values()].filter((match) => match.applied_at === null && !listed.has(match.job_id)).map((match) => match.job_id);
  const summary = `${describeShortlist(shortlist)}; ${changed.length} new or changed, ${gone.length} off the list`;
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

// One line for a run's log: how many jobs Yours lists and why, each role's best title, and the user's ads.
export function describeShortlist({ stats, jobs }: Shortlist): string {
  const n = (value: number | null) => (value === null ? "none" : value.toFixed(3));
  const roles = stats.roles.map((role) => `"${role.title}" best ${n(role.best)}`).join(", ");
  const yours = jobs.filter((job) => job.in_yours).length;
  return (
    `${jobs.length} listed (${yours} in Yours, ${stats.likely} with p >= 0.5, ${jobs.length - yours} applied to); ` +
    `${roles || "no roles"}; ${stats.ads} ads, resume similarity mean ${n(stats.resumeMean)} sd ${n(stats.resumeSd)}`
  );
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
  now: Date,
): MatchRow[] {
  const scoredAt = now.toISOString();
  return jobs.map((job) => ({
    user_id: userId,
    job_id: job.job_id,
    match_score: matchScore(formula, job.p, checkFacts(readJobFacts(job.facts), candidate, now)),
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
