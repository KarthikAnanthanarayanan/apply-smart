import { clearMatches } from "../../../database/queries/matches.js";
import { loadProfile, saveProfile } from "../../../database/queries/profiles.js";
import { linkingDeps, linkNewTitles, UNMATCHED_RETRY_DAYS } from "../titles/standardiseTitles.js";
import { daysBefore } from "../shared/time.js";
import { loadUnmatchedTitles } from "../../../database/queries/titles.js";
import { ConfirmedProfileSchema, type ConfirmedProfile, type ResumeProfile } from "./profile.js";
import { lookupStandardTitleIds, normaliseTitle } from "../../../database/queries/titleSynonyms.js";
import { validationMessage } from "../shared/errors.js";
import { loadLatestResumeProfile } from "./resumes.js";

export type ConfirmResult = { ok: true; unmappedRoles: string[]; errors: string[] } | { ok: false; reason: string };

// What decides a profile's matches. A profile stored before it had details has them null.
type MatchedFields = Pick<ConfirmedProfile, "wanted_roles" | "level"> & {
  state?: string | null;
  education?: unknown[] | null;
  experience?: unknown[] | null;
  projects?: unknown[] | null;
};

// Saves what the user confirmed and link their customTitles to standardTitles and queues 1 message in SCORE_MATCHES per userId
export async function confirmProfile(
  queueScoring: (userId: string) => Promise<void>,
  userId: string,
  input: unknown,
  store: ProfileStore = profileStore,
): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // checks user input (mostly Gemini suggestions + their edits)
  if (!parsed.success)
    return {
      ok: false,
      reason: validationMessage(parsed.error),
    };
  const confirmed = parsed.data;
  // A client that leaves out the details confirms what their newest resume parse found.
  if (!confirmed.education || !confirmed.experience || !confirmed.projects) {
    const resume = await store.loadParsedResume(userId);
    confirmed.education ??= resume?.education ?? [];
    confirmed.experience ??= resume?.experience ?? [];
    confirmed.projects ??= resume?.projects ?? [];
  }

  const previous = await store.loadMatchedFields(userId);

  // When the roles, level or details change, the matches the user hasn't acted on are for the old ones, so they go.
  // They're cleared before the profile is saved as well as after: if saving or the clearing after it failed, a
  // retried confirm would find the profile already saved, see no change and leave them. The clearing after removes
  // any a scoring run for the old profile saved meanwhile.
  const changed = previous !== null && matchedFieldsChanged(previous as MatchedFields, confirmed);
  if (changed) await store.clearMatches(userId);
  await store.saveProfile(userId, confirmed);
  if (changed) await store.clearMatches(userId);

  const errors: string[] = [];
  const mapping = await store.mapRoles(
    // customTitle: [standardTitleId1, standardTitleId2...] AND is saved to synoyms mapped to userId for queue to look up jobs
    confirmed.wanted_roles,
    errors,
  );
  const unmappedRoles = confirmed.wanted_roles.filter((role) => !mapping.has(normaliseTitle(role)));

  await queueScoring(userId);
  return { ok: true, unmappedRoles, errors };
}

// Database calls, and the role mapping, passed in so tests can run without them.
export interface ProfileStore {
  loadMatchedFields: (userId: string) => Promise<unknown>;
  loadParsedResume: (userId: string) => Promise<Pick<ResumeProfile, "education" | "experience" | "projects"> | null>;
  saveProfile: (userId: string, profile: ConfirmedProfile) => Promise<void>;
  clearMatches: (userId: string) => Promise<void>;
  mapRoles: (roles: string[], errors: string[]) => Promise<Map<string, string[]>>;
}

const profileStore: ProfileStore = {
  loadMatchedFields: loadProfile,
  loadParsedResume: loadLatestResumeProfile,
  saveProfile,
  clearMatches,
  mapRoles: (roles, errors) => mapRolesToStandardTitles(roles, errors),
};

// See if previous roles were edited, only then do you delete them as they become redundant!
// Edited education, experience or projects rescore too. A profile stored before it had details (null) only changes
// when the roles or level do.
export function matchedFieldsChanged(previous: MatchedFields, next: MatchedFields): boolean {
  const roles = (r: string[] | null) => [...new Set((r ?? []).map(normaliseTitle))].sort().join("\n");
  const details = (profile: MatchedFields) => JSON.stringify([profile.education, profile.experience, profile.projects]);
  const hadDetails = previous.education != null && previous.experience != null && previous.projects != null;
  return (
    roles(previous.wanted_roles) !== roles(next.wanted_roles) ||
    previous.level !== next.level ||
    (hadDetails && details(previous) !== details(next))
  );
}

// role -> standard title ids WITH lookup then gemini attribution
export async function mapRolesToStandardTitles(
  roles: string[],
  errors: string[],
  deps = roleMappingDeps,
  now = Date.now(),
): Promise<Map<string, string[]>> {
  const titles = [...new Set(roles.map(normaliseTitle).filter(Boolean))];
  const mapping = await deps.lookupStandardTitleIds(titles);
  const misses = titles.filter((title) => !mapping.has(title));
  if (misses.length > 0) {
    // As for job titles, a role Gemini found nothing for goes back to Gemini, not to similarity, and not until
    // UNMATCHED_RETRY_DAYS have passed: every scoring run maps the user's roles, so it was asked again every night.
    const unmatched = await deps.loadUnmatchedTitles(misses);
    const retryFrom = daysBefore(now, UNMATCHED_RETRY_DAYS);
    const untried = misses.filter((title) => !unmatched.has(title));
    const triedBefore = misses.filter((title) => unmatched.has(title) && Date.parse(unmatched.get(title)!) < retryFrom);
    if (untried.length > 0 || triedBefore.length > 0) {
      const { bySimilarity, byGemini } = await linkNewTitles(untried, triedBefore, errors, deps);
      for (const [title, ids] of [...bySimilarity, ...byGemini]) mapping.set(title, ids);
    }
  }
  return mapping;
}

// Database calls on top of the linking steps, passed in so tests can run without them.
export const roleMappingDeps = {
  ...linkingDeps,
  lookupStandardTitleIds,
  loadUnmatchedTitles, // title -> when Gemini last found nothing
};
