import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../database/queries/titles.js";
import { homeOf, type Home } from "../jobs/location/nearby.js";
import type { ResumeProfile } from "../resumes/profile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query, queryInParallel, SCORING_CONNECTIONS } from "../shared/database.js";
import { errorMessage } from "../shared/errors.js";
import { candidateFacts, personGrade, type CandidateFacts } from "./factChecks.js";
import { type MatchFormula } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema, type ScoringProfile } from "./profileText.js";
import {
  scoreAndSave,
  scoreChanged,
  scoringKey,
  stateOf,
  type Role,
  type ScoredState,
  type SavingProgress,
  type ScoringArgs,
  type ScoringStats,
} from "./shortlist.js";

// Database calls, passed in so tests can run without them. A scoring run is SQL with the trained weights (weights.ts)
// and calls no AI: confirming the profile embedded what it compares (userRoles.ts).
export const scoringDeps = {
  // The model in use, read once a run (modelInUse.ts).
  loadFormula: async (): Promise<MatchFormula> => (await modelInUse()).formula,
  loadProfile: loadProfileForScoring,
  loadLatestResumeProfile,
  countScorable: async () =>
    (await query<{ n: number }>("select count(*)::int as n from jobs where summary_embedding is not null", [])).rows[0]!.n,
  // The scoring statement may use parallel workers; the saves after it share the pool, one less than its connections
  // at once so another run can still score.
  scoreAndSave: (args: ScoringArgs, onSaved: (progress: SavingProgress) => unknown) =>
    scoreAndSave({ queryAll: queryInParallel, query }, args, {
      onSaved,
      concurrency: Math.max(1, SCORING_CONNECTIONS - 1),
    }),
  scoreChanged: (args: ScoringArgs, state: ScoredState, onSaved: (progress: SavingProgress) => unknown) =>
    scoreChanged({ queryAll: queryInParallel, query }, args, state, {
      onSaved,
    }),
  loadScoredState: async (userId: string): Promise<ScoredState | null> =>
    (await query<{ s: ScoredState | null }>("select scored_state as s from profiles where id = $1", [userId])).rows[0]?.s ?? null,
  saveScoredState: async (userId: string, state: ScoredState | null) => {
    await query("update profiles set scored_state = $2 where id = $1", [userId, state]);
  },
};

// What a run tells as it goes (scoringEvents.ts sends it on to the API): progress (jobs scored of the open jobs, and
// Yours matches saved), from 0 at its start, and the Yours matches each save saved, best first; the best 30 first.
export type RunEvent = { kind: "progress"; scored: number; total: number; found: number } | { kind: "saved"; jobIds: string[] };

// How a run ended, for the log: "nothing to score" is a user without a confirmed profile.
type ScoringOutcome = "scored" | "nothing to score";

export interface ScoringResult {
  outcome: ScoringOutcome;
  stats: ScoringStats | null;
  errors: string[];
}

// What a run scores the user with: their roles, what their profile shows, and whether their profile has an embedding.
export interface ScoringInputs {
  roles: Role[];
  candidate: CandidateFacts;
  useProfile: boolean;
  staleProfile: boolean; // its embedding is of text the profile no longer has (a resume parsed since they confirmed)
  home: Home | null; // where their newest resume says they live; null when it doesn't say
}

// The user's scoring inputs, or null without a confirmed profile.
export function scoringInputs(loaded: unknown, parsed: ResumeProfile | null, now: Date): ScoringInputs | null {
  const profile = ScoringProfileSchema.safeParse(loaded);
  if (!profile.success) return null;
  const details = profileDetails(profile.data, parsed);
  const candidate = candidateFacts(details, now);
  const saved = profile.data.profile_hash;
  return {
    roles: scoringRoles(profile.data.wanted_roles, profile.data.role_summaries),
    candidate,
    // The embedding of the text the profile had when it was last confirmed; without one no job's ad counts
    // (resumeFitVsYourAverage 0).
    useProfile: saved !== null,
    staleProfile: saved !== null && saved !== profileHash(profileText(details)),
    home: homeOf(parsed?.location),
  };
}

// Scores every open job for the user and saves their matches (shortlist.ts: Yours and the jobs they applied to; each
// change reaches their feed through Realtime). Every profile change runs it again over the whole list. A run with
// errors fails its queue job (worker/index.ts), so pg-boss tries it again.
// formula: the model in use (modelInUse.ts) unless a test gives another.
export async function scoreMatches(
  userId: string,
  deps = scoringDeps,
  {
    now = new Date(),
    formula,
    onEvent = async () => {},
    nightly = false,
  }: {
    now?: Date;
    formula?: MatchFormula;
    onEvent?: (event: RunEvent) => unknown;
    nightly?: boolean;
  } = {},
): Promise<ScoringResult> {
  const errors: string[] = [];
  const [loaded, parsed, total] = await Promise.all([
    deps.loadProfile(userId),
    deps.loadLatestResumeProfile(userId).catch((err) => {
      errors.push(`loading their resume failed: ${errorMessage(err)}`);
      return null;
    }),
    deps.countScorable().catch(() => 0),
  ]);
  const inputs = scoringInputs(loaded, parsed, now);
  if (!inputs) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return { outcome: "nothing to score", stats: null, errors };
  }
  if (inputs.staleProfile) console.log(`user ${userId}: their profile's embedding is of the profile they last confirmed`);

  try {
    await onEvent({ kind: "progress", scored: 0, total, found: 0 });
    let found = 0; // Yours matches saved so far
    const onSaved = async (progress: SavingProgress) => {
      const yours = progress.saved.filter((match) => match.inYours).map((match) => match.id);
      found += yours.length;
      if (yours.length > 0) await onEvent({ kind: "saved", jobIds: yours });
      await onEvent({
        kind: "progress",
        scored: progress.scored,
        total: progress.scored,
        found,
      });
    };
    const args = scoringArgs(userId, inputs, formula ?? (await deps.loadFormula()), now);
    // A nightly run whose inputs and model are those of the last full run grades only the jobs changed since; any
    // other run scores every job and leaves its state for the next nightly run.
    const state = nightly ? await deps.loadScoredState(userId) : null;
    if (state && state.key === scoringKey(args)) {
      const stats = await deps.scoreChanged(args, state, onSaved);
      await deps.saveScoredState(userId, { ...state, at: stats.at! });
      console.log(`user ${userId}: changed jobs only, ${stats.saved} matches saved`);
      return { outcome: "scored", stats, errors };
    }
    await deps.saveScoredState(userId, null); // a run that fails part way leaves no state to build on
    const stats = await deps.scoreAndSave(args, onSaved);
    if (stats.at) await deps.saveScoredState(userId, stateOf(args, stats, stats.at));
    console.log(`user ${userId}: ${describe(stats, inputs.roles)}`);
    return { outcome: "scored", stats, errors };
  } catch (err) {
    errors.push(`scoring failed: ${errorMessage(err)}`);
    return { outcome: "scored", stats: null, errors };
  }
}

export function scoringArgs(userId: string, inputs: ScoringInputs, formula: MatchFormula, now: Date): ScoringArgs {
  const { roles, candidate, useProfile, home } = inputs;
  return {
    userId,
    roles,
    useProfile,
    home,
    grade: personGrade(
      candidate,
      roles.map((role) => role.title),
    ),
    stage: candidate.stage,
    graduationYear: candidate.graduationYear,
    thisYear: now.getFullYear(),
    formula,
  };
}

// The user's roles as scoring compares them: normalised, without blanks or repeats (the first wording of a role kept),
// each with its saved summary (summaries[i] is wanted[i]'s, null while it isn't worked out).
export function scoringRoles(wanted: ScoringProfile["wanted_roles"], summaries: (string | null)[]): Role[] {
  const summaryOf = new Map<string, string | null>(); // normalised title -> its first wording's summary
  wanted.forEach((role, i) => {
    const title = normaliseTitle(role);
    if (title && !summaryOf.has(title)) summaryOf.set(title, summaries[i] ?? null);
  });
  return [...summaryOf].map(([title, summary]) => ({ title, summary }));
}

// One line for a run's log.
export function describe(stats: ScoringStats, roles: Role[]): string {
  const n = (value: number | null) => (value === null ? "none" : value.toFixed(3));
  const best = roles.map((role, i) => `"${role.title}" best ${n(stats.best[i] ?? null)}`).join(", ");
  return (
    `${stats.yours} in Yours (${stats.overCutoff} at the cutoff or more), ${stats.applied} applied to; ` +
    `${stats.saved} saved, ${stats.removed} removed; ${best}; ${stats.ads} ads, resume similarity mean ` +
    `${n(stats.resumeMean)} sd ${n(stats.resumeSd)}`
  );
}
