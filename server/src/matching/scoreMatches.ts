import { loadProfileForScoring, saveProfileEmbedding } from "../../../database/queries/profiles.js";
import { getSetting, MATCH_FORMULA } from "../../../database/queries/settings.js";
import { normaliseTitle } from "../../../database/queries/titles.js";
import { embedProfile, embedRoleSummaries, embedTitles } from "../ai/embeddings/embeddings.js";
import { baseTitle } from "../jobs/ingest/baseTitle.js";
import type { Credential } from "../jobs/ingest/jobFacts.js";
import type { Level } from "../resumes/profile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { queryInParallel } from "../shared/database.js";
import { errorMessage } from "../shared/errors.js";
import { candidateFacts, missingCredentials, personGrade, type CandidateFacts } from "./factChecks.js";
import { readMatchFormula, type MatchFormula } from "./matchFormula.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema, type ScoringProfile } from "./profileText.js";
import { scoreAndSave, type Role, type ScoringArgs, type ScoringStats } from "./shortlist.js";
import { roleSignals } from "./signals.js";

// Database and embedding calls, passed in so tests can run without them. Scoring itself calls no AI: the only requests
// a run makes embed the user's profile, titles and role summaries when they're new (each is looked up first).
export const scoringDeps = {
  loadProfile: loadProfileForScoring,
  loadLatestResumeProfile,
  embedProfile: (text: string) => embedProfile(text),
  saveProfileEmbedding,
  embedTitles: (titles: string[]) => embedTitles(titles),
  embedRoleSummaries: (summaries: string[]) => embedRoleSummaries(summaries),
  loadFormula: () => getSetting<unknown>(MATCH_FORMULA),
  scoreAndSave: (args: ScoringArgs) => scoreAndSave({ query: queryInParallel }, args),
};

// How a run ended, for the log: "nothing to score" is a user without a confirmed profile.
type ScoringOutcome = "scored" | "nothing to score";

interface ScoringResult {
  outcome: ScoringOutcome;
  stats: ScoringStats | null;
  errors: string[];
}

// Scores every open job for the user and saves their matches (shortlist.ts: Yours and the jobs they applied to; each
// change reaches their feed through Realtime). Every profile change runs it again over the whole list. A run with
// errors fails its queue job (worker/index.ts), so pg-boss tries it again.
export async function scoreMatches(userId: string, deps = scoringDeps, { now = new Date() }: { now?: Date } = {}): Promise<ScoringResult> {
  const errors: string[] = [];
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
    return { outcome: "nothing to score", stats: null, errors };
  }
  const details = profileDetails(profile.data, parsed);
  const candidate = candidateFacts(details, now);
  const roles = scoringRoles(profile.data.wanted_roles, candidate);
  // Each title is embedded when the profile is saved, and each role summary on the first run with it, so these are
  // normally lookups only.
  const [hash] = await Promise.all([
    embeddedProfileHash(userId, profileText(details), profile.data.profile_hash, errors, deps),
    deps.embedTitles(roles.map((role) => role.title)).then(
      (embedded) => errors.push(...embedded.errors.map((error) => `embedding their titles failed: ${error}`)),
      (err) => errors.push(`embedding their titles failed: ${errorMessage(err)}`),
    ),
    deps.embedRoleSummaries(roles.map((role) => role.signals.summary)).then(
      (embedded) => errors.push(...embedded.errors.map((error) => `embedding their role summaries failed: ${error}`)),
      (err) => errors.push(`embedding their role summaries failed: ${errorMessage(err)}`),
    ),
  ]);

  try {
    // Without the profile's embedding of its current text, no job's ad counts: every fitZ is 0.
    const stats = await deps.scoreAndSave(scoringArgs(userId, roles, candidate, hash !== null, formula, now));
    console.log(`user ${userId}: ${describe(stats, roles)}`);
    return { outcome: "scored", stats, errors };
  } catch (err) {
    errors.push(`scoring failed: ${errorMessage(err)}`);
    return { outcome: "scored", stats: null, errors };
  }
}

export function scoringArgs(
  userId: string,
  roles: Role[],
  candidate: CandidateFacts,
  useProfile: boolean,
  formula: MatchFormula,
  now: Date,
): ScoringArgs {
  return {
    userId,
    roles,
    useProfile,
    grade: personGrade(
      candidate,
      roles.map((role) => role.title),
    ),
    stage: candidate.stage,
    missingCredentials: missingCredentials(candidate),
    graduationYear: candidate.graduationYear,
    thisYear: now.getFullYear(),
    formula,
  };
}

const INTERN = /\bintern(ship)?s?\b/i;

// The user's roles as scoring compares them: normalised, without blanks or repeats, each with its signals and the
// title a match nearest it shows. A student's intern title ("Software Engineer Intern") and its plain title share a
// base (baseTitle): an internship nearest either shows the intern title, any other job the plain one.
export function scoringRoles(wanted: ScoringProfile["wanted_roles"], candidate: CandidateFacts): Role[] {
  const seen = new Map<string, string>(); // normalised title -> as the user wrote it
  for (const role of wanted) {
    const title = normaliseTitle(role);
    if (title && !seen.has(title)) seen.set(title, role.trim().replace(/\s+/g, " "));
  }
  const titles = [...seen.keys()];
  const signals = roleSignals(titles, personGrade(candidate, titles), candidate.credentials);
  return titles.map((title, i) => {
    const sameBase = titles.filter((other) => baseTitle(other) === baseTitle(title));
    const intern = sameBase.find((other) => INTERN.test(other));
    const plain = sameBase.find((other) => !INTERN.test(other));
    return {
      title,
      signals: signals[i]!,
      shown: { internship: seen.get(intern ?? title)!, other: seen.get(plain ?? title)! },
    };
  });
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
