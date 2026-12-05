import { loadProfileForScoring, saveProfile } from "../../../database/queries/profiles.js";
import { ConfirmedProfileSchema, type ConfirmedProfile, type ResumeProfile } from "./profile.js";
import { loadCustomTitles, normaliseTitle } from "../../../database/queries/titles.js";
import { embedTitles } from "../ai/embeddings/embeddings.js";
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

// Saves what the user confirmed, embeds the titles custom_titles doesn't have yet and queues a scoring run when anything
// that decides their matches changed.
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
  const changed = !previous || !previous.level || (previous.wanted_roles ?? []).length === 0 || matchedFieldsChanged(previous, confirmed);
  await store.saveProfile(userId, confirmed);

  // Only the titles custom_titles doesn't have yet are embedded: a title another user chose is looked up.
  const errors: string[] = [];
  const embedded = await store.embedTitles(roleTitles(confirmed.wanted_roles), errors);
  const unmappedRoles = confirmed.wanted_roles.filter((role) => !embedded.has(normaliseTitle(role)));

  // Any change rescores the user's whole list: it takes a second and calls no AI but the new profile's embedding, so it
  // starts straight away. A run that last failed is tried again on any save.
  if (changed || (await scoring.lastRunFailed(userId))) await scoring.queue(userId);
  return { ok: true, unmappedRoles, errors };
}

// The user's roles as custom_titles keys them: normalised, without blanks or repeats.
export function roleTitles(roles: string[] | null | undefined): string[] {
  return [...new Set((roles ?? []).map(normaliseTitle).filter(Boolean))];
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
  embedTitles: (titles: string[], errors: string[]) => Promise<Set<string>>; // the titles embedded once it's done
}

const profileStore: ProfileStore = {
  loadMatchedFields: loadProfileForScoring,
  loadParsedResume: loadLatestResumeProfile,
  saveProfile,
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

// Whether the roles (in any order), level or details changed (spacing alone isn't a change). A profile stored before it had details
// (null) only changes when the roles or level do.
export function matchedFieldsChanged(previous: MatchedFields, next: MatchedFields): boolean {
  const hadDetails = previous.education != null && previous.experience != null && previous.projects != null;
  const roles = (profile: MatchedFields) => JSON.stringify(roleTitles(profile.wanted_roles).sort());
  return (
    roles(previous) !== roles(next) || previous.level !== next.level || (hadDetails && detailsContent(previous) !== detailsContent(next))
  );
}
