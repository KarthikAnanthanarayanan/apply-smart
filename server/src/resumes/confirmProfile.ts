import { removeTitleMatches } from "../../../database/queries/matches.js";
import { loadProfileForScoring, saveProfile } from "../../../database/queries/profiles.js";
import { ConfirmedProfileSchema, type ConfirmedProfile, type ResumeProfile } from "./profile.js";
import { loadCustomTitles, normaliseTitle } from "../../../database/queries/titles.js";
import { embedTitles } from "../ai/embeddings/embeddings.js";
import { getSetting, MATCH_FORMULA } from "../../../database/queries/settings.js";
import { readMatchFormula } from "../matching/matchFormula.js";
import { errorMessage, validationMessage } from "../shared/errors.js";
import { loadLatestResumeProfile } from "./resumes.js";

export type ConfirmResult = { ok: true; unmappedRoles: string[]; errors: string[] } | { ok: false; reason: string };

// What decides a profile's matches. A profile stored before it had details has them null.
type MatchedFields = Pick<ConfirmedProfile, "wanted_roles" | "level"> & {
  education?: unknown[] | null;
  experience?: unknown[] | null;
  projects?: unknown[] | null;
};

// The user's scoring runs, through pg-boss.
export interface ScoringQueue {
  queue: (userId: string) => Promise<void>;
  lastRunFailed: (userId: string) => Promise<boolean>; // their newest run failed its last attempt
}

// Saves what the user confirmed, embeds the titles custom_titles doesn't have yet and queues 1 message in SCORE_MATCHES per userId
export async function confirmProfile(
  scoring: ScoringQueue,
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

  const previous = (await store.loadMatchedFields(userId)) as MatchedFields | null;
  const firstConfirm = !previous || !previous.level || (previous.wanted_roles ?? []).length === 0;
  const { added, removed } = firstConfirm ? { added: [], removed: [] } : roleChanges(previous.wanted_roles, confirmed.wanted_roles);
  const remaining = roleTitles(confirmed.wanted_roles);
  const detailsChanged = !firstConfirm && matchedFieldsChanged(previous, confirmed);

  // Every title is embedded first: a removed title's matches move to a remaining title that reaches them, and an added
  // title's run finds its jobs. A title already embedded, for this user or any other, costs nothing.
  const errors: string[] = [];
  const embedded = await store.embedTitles(remaining, errors);

  // When the roles, level or details change, the matches the user hasn't acted on are for the old ones, so they go.
  // They're cleared before the profile is saved as well as after: if saving or the clearing after it failed, a
  // retried confirm would find the profile already saved, see no change and leave them. The clearing after removes
  // any a scoring run for the old profile saved meanwhile.
  // A match a remaining role's title reaches at the formula's floor moves to that role; the run queued below grades it.
  const floor = removed.length > 0 ? await store.loadFloor() : 0;
  if (removed.length > 0) await store.removeTitleMatches(userId, removed, remaining, floor);
  await store.saveProfile(userId, confirmed);
  if (removed.length > 0) await store.removeTitleMatches(userId, removed, remaining, floor);
  const unmappedRoles = confirmed.wanted_roles.filter((role) => !embedded.has(normaliseTitle(role)));

  // A run grades the user's whole shortlist again: after an added or removed role (each job's titleFit is the best
  // across their roles), and after changed details, whose new profile it embeds first. It takes seconds and calls no
  // AI but that embedding, so it starts straight away. A run that last failed is tried again on any save.
  const rolesChanged = added.length > 0 || removed.length > 0;
  if (firstConfirm || rolesChanged || detailsChanged || (await scoring.lastRunFailed(userId))) await scoring.queue(userId);
  return { ok: true, unmappedRoles, errors };
}

// The user's roles as match_candidates looks them up: normalised, without blanks or repeats.
export function roleTitles(roles: string[] | null | undefined): string[] {
  return [...new Set((roles ?? []).map(normaliseTitle).filter(Boolean))];
}

// The roles a save adds and removes, normalised.
function roleChanges(previous: string[] | null | undefined, next: string[]): { added: string[]; removed: string[] } {
  const before = roleTitles(previous);
  const after = roleTitles(next);
  return { added: after.filter((role) => !before.includes(role)), removed: before.filter((role) => !after.includes(role)) };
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

// Database calls, and the role mapping, passed in so tests can run without them.
export interface ProfileStore {
  loadMatchedFields: (userId: string) => Promise<unknown>;
  loadParsedResume: (userId: string) => Promise<Pick<ResumeProfile, "education" | "experience" | "projects"> | null>;
  saveProfile: (userId: string, profile: ConfirmedProfile) => Promise<void>;
  removeTitleMatches: (userId: string, removed: string[], remaining: string[], cutoff: number) => Promise<unknown>;
  loadFloor: () => Promise<number>; // the match formula's floor
  embedTitles: (titles: string[], errors: string[]) => Promise<Set<string>>; // the titles embedded once it's done
}

const profileStore: ProfileStore = {
  loadMatchedFields: loadProfileForScoring,
  loadParsedResume: loadLatestResumeProfile,
  saveProfile,
  removeTitleMatches,
  loadFloor: async () => readMatchFormula(await getSetting<unknown>(MATCH_FORMULA)).floor,
  embedTitles: embedAndCheck,
};

// Adds the titles custom_titles doesn't have yet. Which of them it has once it's done: a title that couldn't
// be embedded now is tried again by its next scoring run.
async function embedAndCheck(titles: string[], errors: string[]): Promise<Set<string>> {
  try {
    const result = await embedTitles(titles);
    errors.push(...result.errors);
    return await loadCustomTitles(titles);
  } catch (err) {
    errors.push(`embedding titles failed: ${errorMessage(err)}`);
    return new Set();
  }
}

// See if previous roles were edited, only then do you delete them as they become redundant!
// Edited education, experience or projects rescore too. A profile stored before it had details (null) only changes
// when the roles or level do.
export function matchedFieldsChanged(previous: MatchedFields, next: MatchedFields): boolean {
  const hadDetails = previous.education != null && previous.experience != null && previous.projects != null;
  return previous.level !== next.level || (hadDetails && detailsContent(previous) !== detailsContent(next));
}
