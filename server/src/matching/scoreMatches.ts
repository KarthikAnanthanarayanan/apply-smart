import { loadExistingJobIds } from "../../../database/queries/jobs.js";
import { loadMatchFits, loadStaleMatches, loadTitleCandidates, saveMatches, type MatchFit } from "../../../database/queries/matches.js";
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
import { errorMessage } from "../shared/errors.js";
import { retrySave, saveFailed } from "../shared/retrySave.js";
import { candidateFacts, checkFacts, type CandidateFacts } from "./factChecks.js";
import { matchScore, readMatchFormula, type MatchFormula } from "./matchFormula.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema } from "./profileText.js";
import { describeSelection, MATCH_CUTOFF, MIN_CANDIDATES, selectCandidates, type FoundJob } from "./selectCandidates.js";

const GRADE_BATCH_SIZE = 500; // jobs whose fits are loaded, and matches saved, at once

// A match as saved to job_matches. applied_at is left as it is.
interface MatchRow {
  user_id: string;
  job_id: string;
  match_score: number;
  matched_title: string;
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
  loadTitleCandidates,
  loadStaleMatches,
  loadMatchFits,
  loadFormula: () => getSetting<unknown>(MATCH_FORMULA),
  saveShortlistSize,
  saveMatches,
  loadExistingJobIds,
  recordScoringOutcome,
};

// How a run ended, for the log: "nothing to score" is a user without a confirmed profile, "nothing new" one whose
// shortlist is all graded with their current profile.
type ScoringOutcome = "scored" | "nothing to score" | "nothing new";

interface ScoringResult {
  outcome: ScoringOutcome;
  graded: number;
  errors: string[];
}

// Grades the user's shortlisted jobs that are new to them, and re-grades their matches graded with a profile they've
// since changed, saving them to job_matches, which Realtime pushes to their feed. Then records whether the run finished
// without errors, so their next save can try again if it didn't.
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
  const profile = ScoringProfileSchema.safeParse(await deps.loadProfile(userId));
  if (!profile.success) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return { outcome: "nothing to score", graded: 0, errors };
  }
  let parsed = null;
  try {
    parsed = await deps.loadLatestResumeProfile(userId);
  } catch (err) {
    errors.push(`loading their resume failed: ${errorMessage(err)}`);
  }
  const details = profileDetails(profile.data, parsed);
  const hash = await embeddedProfileHash(userId, profileText(details), profile.data.profile_hash, errors, deps);

  // Each title is embedded when the profile is saved, so this is normally a lookup only.
  const titles = roleTitles(profile.data.wanted_roles);
  try {
    const embedded = await deps.embedTitles(titles);
    errors.push(...embedded.errors.map((error) => `embedding their titles failed: ${error}`));
  } catch (err) {
    errors.push(`embedding their titles failed: ${errorMessage(err)}`);
  }
  const found = new Map<string, FoundJob[]>();
  await Promise.all(
    titles.map(async (title) => {
      try {
        found.set(title, await deps.loadTitleCandidates(userId, title, MATCH_CUTOFF, MIN_CANDIDATES));
      } catch (err) {
        errors.push(`loading the jobs for "${title}" failed: ${errorMessage(err)}`);
      }
    }),
  );
  // Map order is the titles' order, whichever loaded first.
  const selection = selectCandidates(new Map(titles.flatMap((title) => (found.has(title) ? [[title, found.get(title)!]] : []))));
  // Without the profile's embedding, matches graded with the one before it keep their grades until it's made.
  let stale: string[] = [];
  if (hash !== null) {
    try {
      stale = await deps.loadStaleMatches(userId, hash);
    } catch (err) {
      errors.push(`loading stale matches failed: ${errorMessage(err)}`);
    }
  }
  const toGrade = [...new Set([...selection.jobs.filter((job) => !job.graded).map((job) => job.id), ...stale])];
  try {
    await deps.saveShortlistSize(userId, toGrade.length);
  } catch (err) {
    errors.push(errorMessage(err));
  }
  const summary = `${selection.jobs.length} shortlisted (${describeSelection(selection)}), ${stale.length} stale`;
  if (toGrade.length === 0) {
    console.log(`user ${userId}: nothing new to grade, ${summary}`);
    return { outcome: "nothing new", graded: 0, errors };
  }

  const formula = readMatchFormula(
    await deps.loadFormula().catch((err) => {
      errors.push(`loading the formula failed: ${errorMessage(err)}`);
      return null;
    }),
  );
  const candidate = candidateFacts(details);
  let graded = 0;
  for (let start = 0; start < toGrade.length; start += GRADE_BATCH_SIZE) {
    const batch = toGrade.slice(start, start + GRADE_BATCH_SIZE);
    try {
      const rows = gradedRows(userId, await deps.loadMatchFits(userId, batch), formula, candidate, hash, now);
      const { saved, error } = await saveExisting(rows, deps);
      if (error) errors.push(`saving matches ${start + 1}-${start + batch.length} failed: ${error}`);
      graded += saved;
    } catch (err) {
      errors.push(`grading matches ${start + 1}-${start + batch.length} failed: ${errorMessage(err)}`);
    }
  }
  console.log(`user ${userId}: graded ${graded}/${toGrade.length}, ${summary}`);
  return { outcome: "scored", graded, errors };
}

// The hash of the profile text its saved embedding was made from, embedding it first when it's new. Null when it
// couldn't be embedded: the run then grades new jobs on their titles alone, saved with no hash so the next run grades
// them again.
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
  fits: MatchFit[],
  formula: MatchFormula,
  candidate: CandidateFacts,
  hash: string | null,
  now: Date,
): MatchRow[] {
  const scoredAt = now.toISOString();
  return fits.map((fit) => ({
    user_id: userId,
    job_id: fit.job_id,
    // A job graded before its user's profile was embedded is graded on its title alone, like one whose ad has none.
    match_score: matchScore(
      formula,
      { titleFit: fit.title_fit, profileFit: hash === null ? null : fit.profile_fit },
      checkFacts(readJobFacts(fit.facts), candidate, now),
    ),
    matched_title: fit.matched_title,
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
