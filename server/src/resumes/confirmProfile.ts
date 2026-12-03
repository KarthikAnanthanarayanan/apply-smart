import { createHash } from "node:crypto";
import { removeRoleMatches } from "../../../database/queries/matches.js";
import { loadProfileForScoring, saveProfile } from "../../../database/queries/profiles.js";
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

// The saved profile a confirm compares with: null for a user who has never saved one.
type SavedProfile = MatchedFields & { profile_hash?: string | null; last_scoring_ok?: boolean | null };

// Seconds a re-scoring run for changed details waits after the user's last save.
export const RESCORE_DEBOUNCE_SECONDS = 60;

// Saves what the user confirmed and link their customTitles to standardTitles and queues 1 message in SCORE_MATCHES per userId
export async function confirmProfile(
  queueScoring: (userId: string, delaySeconds?: number) => Promise<void>,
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

  const previous = (await store.loadMatchedFields(userId)) as SavedProfile | null;
  const firstConfirm = !previous || !previous.level || (previous.wanted_roles ?? []).length === 0;
  const { added, removed } = firstConfirm ? { added: [], removed: [] } : roleChanges(previous.wanted_roles, confirmed.wanted_roles);
  const remaining = roleTitles(confirmed.wanted_roles);
  const detailsChanged = !firstConfirm && matchedFieldsChanged(previous, confirmed);

  // When the roles, level or details change, the matches the user hasn't acted on are for the old ones, so they go.
  // They're cleared before the profile is saved as well as after: if saving or the clearing after it failed, a
  // retried confirm would find the profile already saved, see no change and leave them. The clearing after removes
  // any a scoring run for the old profile saved meanwhile.
  if (removed.length > 0) await store.removeRoleMatches(userId, removed, remaining);
  // Matches scored with other details are stale from here: they stay listed until they're re-scored.
  const hash = firstConfirm || detailsChanged ? { profile_hash: profileHash(confirmed) } : {};
  await store.saveProfile(userId, { ...confirmed, ...hash });
  if (removed.length > 0) await store.removeRoleMatches(userId, removed, remaining);

  const errors: string[] = [];
  const mapping = await store.mapRoles(
    // customTitle: [standardTitleId1, standardTitleId2...] AND is saved to synoyms mapped to userId for queue to look up jobs
    confirmed.wanted_roles,
    errors,
  );
  const unmappedRoles = confirmed.wanted_roles.filter((role) => !mapping.has(normaliseTitle(role)));

  // match_candidates skips jobs the user already has a match for, so a run after an added role grades only new jobs.
  // Changed details wait until the user stops editing; a run that last failed is tried again on any save.
  if (firstConfirm || added.length > 0 || previous.last_scoring_ok !== true) await queueScoring(userId);
  else if (detailsChanged) await queueScoring(userId, RESCORE_DEBOUNCE_SECONDS);
  return { ok: true, unmappedRoles, errors };
}

// The user's roles as match_candidates looks them up: normalised, without blanks or repeats.
function roleTitles(roles: string[] | null | undefined): string[] {
  return [...new Set((roles ?? []).map(normaliseTitle).filter(Boolean))];
}

// The roles a save adds and removes, normalised.
export function roleChanges(previous: string[] | null | undefined, next: string[]): { added: string[]; removed: string[] } {
  const before = roleTitles(previous);
  const after = roleTitles(next);
  return { added: after.filter((role) => !before.includes(role)), removed: before.filter((role) => !after.includes(role)) };
}

export function rolesChanged(previous: MatchedFields, next: MatchedFields): boolean {
  const { added, removed } = roleChanges(previous.wanted_roles, next.wanted_roles);
  return added.length > 0 || removed.length > 0;
}

// Every text in the value trimmed, with runs of whitespace as one space, so an edit that only moves spaces is none.
function normalisedContent(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (Array.isArray(value)) return value.map(normalisedContent);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalisedContent(item)]));
  return value;
}

function detailsContent(profile: MatchedFields): string {
  return JSON.stringify(normalisedContent([profile.education, profile.experience, profile.projects]));
}

// The hash of what a match is scored with besides the roles: the level and the details.
export function profileHash(profile: MatchedFields): string {
  return createHash("sha256")
    .update(JSON.stringify([profile.level, detailsContent(profile)]))
    .digest("hex");
}

// Database calls, and the role mapping, passed in so tests can run without them.
export interface ProfileStore {
  loadMatchedFields: (userId: string) => Promise<unknown>;
  loadParsedResume: (userId: string) => Promise<Pick<ResumeProfile, "education" | "experience" | "projects"> | null>;
  saveProfile: (userId: string, profile: ConfirmedProfile & { profile_hash?: string }) => Promise<void>;
  removeRoleMatches: (userId: string, removed: string[], remaining: string[]) => Promise<unknown>;
  mapRoles: (roles: string[], errors: string[]) => Promise<Map<string, string[]>>;
}

const profileStore: ProfileStore = {
  loadMatchedFields: loadProfileForScoring,
  loadParsedResume: loadLatestResumeProfile,
  saveProfile,
  removeRoleMatches,
  mapRoles: (roles, errors) => mapRolesToStandardTitles(roles, errors),
};

// See if previous roles were edited, only then do you delete them as they become redundant!
// Edited education, experience or projects rescore too. A profile stored before it had details (null) only changes
// when the roles or level do.
export function matchedFieldsChanged(previous: MatchedFields, next: MatchedFields): boolean {
  const hadDetails = previous.education != null && previous.experience != null && previous.projects != null;
  return previous.level !== next.level || (hadDetails && detailsContent(previous) !== detailsContent(next));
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
