import { loadProfileForScoring, saveProfile } from "../../../database/queries/profiles.js";
import { prepareScoring } from "../matching/userRoles.js";
import { ConfirmedProfileSchema, type ConfirmedProfile } from "./profile.js";
import { normaliseTitle } from "../../../database/queries/titles.js";
import { validationMessage } from "../shared/errors.js";
import { loadLatestResumeProfile } from "./resumes.js";

export type ConfirmResult = { ok: true; unmappedRoles: string[]; errors: string[] } | { ok: false; reason: string };

// What decides a profile's matches. A profile stored before it had details has them null.
type MatchedFields = Pick<ConfirmedProfile, "wanted_roles" | "level"> & {
  education?: unknown[] | null;
  experience?: unknown[] | null;
  projects?: unknown[] | null;
};
// A saved profile: with its roles' summaries and its embedding's hash.
type SavedProfile = MatchedFields & { role_summaries?: (string | null)[] | null; profile_hash?: string | null };

// The user's scoring runs, through pg-boss.
export interface ScoringQueue {
  queue: (userId: string) => Promise<void>;
  lastRunFailed: (userId: string) => Promise<boolean>; // their newest run failed its last attempt
}

const rolesKey = (profile: MatchedFields) =>
  JSON.stringify([...new Set((profile.wanted_roles ?? []).map(normaliseTitle).filter(Boolean))].sort());
const detailsKey = (profile: MatchedFields) => JSON.stringify(normalisedContent([profile.education, profile.experience, profile.projects]));

// Saves what the user confirmed, with what scoring compares (userRoles.ts: their roles' summaries and their profile's
// embedding, each embedded only when new), then queues a scoring run when anything that decides their matches changed.
// The run is SQL alone, so it starts at once. errors: what couldn't be embedded (the run scores without it, and the
// next confirm tries again). unmappedRoles stays in the answer for the API's shape, always empty: every role is matched
// by its summary.
export async function confirmProfile(scoring: ScoringQueue, userId: string, input: unknown): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // checks user input (mostly Gemini suggestions + their edits)
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  const confirmed = parsed.data;
  // A client that leaves out the details confirms what their newest resume parse found.
  if (!confirmed.education || !confirmed.experience || !confirmed.projects) {
    const resume = await loadLatestResumeProfile(userId);
    confirmed.education ??= resume?.education ?? [];
    confirmed.experience ??= resume?.experience ?? [];
    confirmed.projects ??= resume?.projects ?? [];
  }

  const previous = (await loadProfileForScoring(userId)) as SavedProfile | null;
  // Whether the roles (normalised, in any order, without blanks or repeats), level or details changed (spacing alone
  // isn't a change). A profile stored before it had details (null) only changes when the roles or level do. A profile
  // never confirmed (no level or roles) has changed: a confirmed one always has both.
  const hadDetails = previous?.education != null && previous.experience != null && previous.projects != null;
  const changed =
    !previous ||
    (previous.wanted_roles ?? []).length === 0 ||
    rolesKey(previous) !== rolesKey(confirmed) ||
    previous.level !== confirmed.level ||
    (hadDetails && detailsKey(previous) !== detailsKey(confirmed));
  await saveProfile(userId, confirmed);
  const prepared = await prepareScoring(userId, confirmed, previous, true);

  // Any change rescores the user's whole list. A run that last failed is tried again on any save.
  if (changed || prepared.changed || (await scoring.lastRunFailed(userId))) await scoring.queue(userId);
  return { ok: true, unmappedRoles: [], errors: prepared.errors };
}

// Every text in the value trimmed, with runs of whitespace as one space, so an edit that only moves spaces is none.
function normalisedContent(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (Array.isArray(value)) return value.map(normalisedContent);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalisedContent(item)]));
  return value;
}
