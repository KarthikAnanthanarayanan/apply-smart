import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../database/queries/titles.js";
import type { ResumeProfile } from "../resumes/profile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query, queryInParallel, SCORING_CONNECTIONS } from "../shared/database.js";
import { errorMessage } from "../shared/errors.js";
import { personGrade, personStage, type CandidateFacts } from "./factChecks.js";
import { type MatchFormula } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema } from "./profileText.js";
import {
  scoreAndSave,
  scoreChanged,
  scoringKey,
  type Role,
  type ScoredState,
  type SavingProgress,
  type ScoringArgs,
  type ScoringStats,
} from "./shortlist.js";

// What a run tells as it goes (scoringEvents.ts sends it on to the API): progress (jobs scored of the open jobs, and
// Yours matches saved), from 0 at its start, and the Yours matches each save saved, best first; the best 30 first.
export type RunEvent = { kind: "progress"; scored: number; total: number; found: number } | { kind: "saved"; jobIds: string[] };

// What a run scores the user with: their roles, what their profile shows, and whether their profile has an embedding.
interface ScoringInputs {
  roles: Role[];
  candidate: CandidateFacts;
  useProfile: boolean;
  staleProfile: boolean; // its embedding is of text the profile no longer has (a resume parsed since they confirmed)
}

// The user's scoring inputs, or null without a confirmed profile.
export function scoringInputs(loaded: unknown, parsed: ResumeProfile | null, now: Date): ScoringInputs | null {
  const profile = ScoringProfileSchema.safeParse(loaded);
  if (!profile.success) return null;
  const details = profileDetails(profile.data, parsed);
  const saved = profile.data.profile_hash;
  // The user's roles as scoring compares them: normalised, without blanks or repeats (the first wording of a role kept),
  // each with its saved summary (role_summaries[i] is wanted_roles[i]'s, null while it isn't worked out).
  const summaryOf = new Map<string, string | null>(); // normalised title -> its first wording's summary
  profile.data.wanted_roles.forEach((role, i) => {
    const title = normaliseTitle(role);
    if (title && !summaryOf.has(title)) summaryOf.set(title, profile.data.role_summaries[i] ?? null);
  });
  return {
    roles: [...summaryOf].map(([title, summary]) => ({ title, summary })),
    candidate: {
      level: details.level,
      yearsExperience: details.years_experience,
      stage: personStage(details.education, now, details.level),
    },
    // The embedding of the text the profile had when it was last confirmed; without one no job's ad counts
    // (resumeFitVsYourAverage 0).
    useProfile: saved !== null,
    staleProfile: saved !== null && saved !== profileHash(profileText(details)),
  };
}

// Tells of a save: its Yours matches, then the run's progress with the Yours matches saved so far.
async function tellSaved(onEvent: (event: RunEvent) => unknown, run: { found: number }, progress: SavingProgress) {
  const yours = progress.saved.filter((match) => match.inYours).map((match) => match.id);
  run.found += yours.length;
  if (yours.length > 0) await onEvent({ kind: "saved", jobIds: yours });
  await onEvent({ kind: "progress", scored: progress.scored, total: progress.scored, found: run.found });
}

const saveState = (userId: string, state: ScoredState | null) =>
  query("update profiles set scored_state = $2 where id = $1", [userId, state]);

const n = (value: number | null) => (value === null ? "none" : value.toFixed(3));

// Scores every open job for the user and saves their matches (shortlist.ts: Yours and the jobs they applied to; the
// API tells their feed of each). Every profile change runs it again over the whole list. A run with
// errors fails its queue job (worker/index.ts), so pg-boss tries it again.
// A scoring run is SQL with the trained weights and calls no AI: confirming the profile embedded what it compares
// (userRoles.ts). outcome, for the log: "nothing to score" is a user without a confirmed profile.
export async function scoreMatches(
  userId: string,
  { onEvent = async () => {}, incremental = false }: { onEvent?: (event: RunEvent) => unknown; incremental?: boolean } = {},
): Promise<{ outcome: "scored" | "nothing to score"; stats: ScoringStats | null; errors: string[] }> {
  const errors: string[] = [];
  const [loaded, parsed, total] = await Promise.all([
    loadProfileForScoring(userId),
    loadLatestResumeProfile(userId).catch((err) => {
      errors.push(`loading their resume failed: ${errorMessage(err)}`);
      return null;
    }),
    query<{ n: number }>("select count(*)::int as n from jobs where summary_embedding is not null", [])
      .then(({ rows }) => rows[0]!.n)
      .catch(() => 0),
  ]);
  const inputs = scoringInputs(loaded, parsed, new Date());
  if (!inputs) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return { outcome: "nothing to score", stats: null, errors };
  }
  if (inputs.staleProfile) console.log(`user ${userId}: their profile's embedding is of the profile they last confirmed`);

  try {
    await onEvent({ kind: "progress", scored: 0, total, found: 0 });
    const run = { found: 0 }; // Yours matches saved so far
    // The model in use, read once a run (modelInUse.ts), so every job in it is graded by one version.
    const args = scoringArgs(userId, inputs, (await modelInUse()).formula);
    // The scoring statement may use parallel workers; the saves after it share the pool.
    const db = { queryAll: queryInParallel, query };
    // An incremental run (a stale user opening the app) whose inputs and model are those of the last full run grades
    // only the jobs changed since; any other run scores every job and leaves its state for the incremental runs after it.
    const state = incremental
      ? ((await query<{ s: ScoredState | null }>("select scored_state as s from profiles where id = $1", [userId])).rows[0]?.s ?? null)
      : null;
    if (state && state.key === scoringKey(args)) {
      const stats = await scoreChanged(db, args, state, { onSaved: (progress) => tellSaved(onEvent, run, progress) });
      await saveState(userId, { ...state, at: stats.at! });
      console.log(`user ${userId}: changed jobs only, ${stats.saved} matches saved`);
      return { outcome: "scored", stats, errors };
    }
    await saveState(userId, null); // a run that fails part way leaves no state to build on
    // One save fewer than the statement's connections at once, so another run can still score.
    const stats = await scoreAndSave(db, args, {
      onSaved: (progress) => tellSaved(onEvent, run, progress),
      concurrency: Math.max(1, SCORING_CONNECTIONS - 1),
    });
    if (stats.at) await saveState(userId, { key: scoringKey(args), at: stats.at, resumeMean: stats.resumeMean, resumeSd: stats.resumeSd });
    const best = inputs.roles.map((role, i) => `"${role.title}" best ${n(stats.best[i] ?? null)}`).join(", ");
    console.log(
      `user ${userId}: ${stats.yours} in Yours (${stats.overCutoff} at the cutoff or more), ${stats.applied} applied to; ` +
        `${stats.saved} saved, ${stats.removed} removed; ${best}; ${stats.ads} ads, resume similarity mean ` +
        `${n(stats.resumeMean)} sd ${n(stats.resumeSd)}`,
    );
    return { outcome: "scored", stats, errors };
  } catch (err) {
    errors.push(`scoring failed: ${errorMessage(err)}`);
    return { outcome: "scored", stats: null, errors };
  }
}

export function scoringArgs(userId: string, inputs: ScoringInputs, formula: MatchFormula): ScoringArgs {
  const { roles, candidate, useProfile } = inputs;
  return {
    userId,
    roles,
    useProfile,
    grade: personGrade(
      candidate,
      roles.map((role) => role.title),
    ),
    stage: candidate.stage,
    formula,
  };
}
