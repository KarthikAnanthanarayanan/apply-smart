import { loadProfileForScoring, saveProfileEmbedding } from "../../../database/queries/profiles.js";
import { supabase } from "../../../database/client.js";
import { normaliseTitle } from "../../../database/queries/titles.js";
import { embedProfile, embedRoleSummaries, embedTitles } from "../ai/embeddings/embeddings.js";
import type { ResumeProfile } from "../resumes/profile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query } from "../shared/database.js";
import { errorMessage } from "../shared/errors.js";
import { candidateFacts, personGrade, type CandidateFacts } from "./factChecks.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema, type ScoringProfile } from "./profileText.js";
import type { Queryable } from "./shortlist.js";
import { roleSummaryText, roleTitleText } from "./signals.js";

// What a scoring run compares, made when the user confirms their profile so the run itself is SQL and calls no AI:
// each role's summary (signals.ts: the role, its field and the user's grade) in role_summaries and its title
// (roleTitleText) in title_embeddings, each with its embedding, made once for every user with it; the user's roles with
// their summaries in user_role_summaries, in their order; and the embedding of their profile's text.

// Each of the user's roles' summary, in their order: a role written two ways that normalise alike has one summary.
export function roleSummaries(wanted: string[], candidate: CandidateFacts): string[] {
  const titles = [...new Set(wanted.map(normaliseTitle).filter(Boolean))];
  const grade = personGrade(candidate, titles);
  const summaryOf = new Map(titles.map((title) => [title, roleSummaryText(title, grade)]));
  return wanted.map((role) => summaryOf.get(normaliseTitle(role))!);
}

export interface UserRole {
  title: string; // as the user wrote it
  summary: string | null; // null when it couldn't be embedded
}

// Saves the user's roles in this order, in one statement: a role they dropped goes, a kept one gets its new place and
// summary.
export async function saveUserRoles(db: Queryable, userId: string, roles: UserRole[]): Promise<void> {
  await db.query(
    `with gone as (
       delete from user_role_summaries where user_id = $1 and not (role_title = any ($2::text[]))
     )
     insert into user_role_summaries (user_id, role_title, position, summary)
     select $1, r.title, (r.n - 1)::smallint, r.summary from unnest($2::text[], $3::text[]) with ordinality as r (title, summary, n)
     on conflict (user_id, role_title) do update set position = excluded.position, summary = excluded.summary
       where user_role_summaries.position is distinct from excluded.position
          or user_role_summaries.summary is distinct from excluded.summary`,
    [userId, roles.map((role) => role.title), roles.map((role) => role.summary)],
  );
}

// Database and embedding calls, passed in so tests can run without them.
export const preparingDeps = {
  loadLatestResumeProfile,
  embedRoleSummaries: (summaries: string[]) => embedRoleSummaries(summaries),
  embedTitles: (titles: string[]) => embedTitles(titles),
  embedProfile: (text: string) => embedProfile(text),
  saveProfileEmbedding,
  saveUserRoles: (userId: string, roles: UserRole[]) => saveUserRoles({ query }, userId, roles),
};

type ConfirmedFields = Pick<ScoringProfile, "wanted_roles" | "level"> & {
  education?: ScoringProfile["education"];
  experience?: ScoringProfile["experience"];
  projects?: ScoringProfile["projects"];
};
// What was saved before: the roles' summaries and the profile embedding's hash.
type Saved = { wanted_roles?: string[] | null; role_summaries?: (string | null)[] | null; profile_hash?: string | null } | null;

interface Prepared {
  changed: boolean; // a role's summary or the profile's embedding is new: the user's matches change with it
  errors: string[];
}

// Makes what scoring compares for the user's confirmed profile, embedding only what's new: a summary role_summaries
// doesn't have, a title title_embeddings doesn't, and the profile's text when its embedding is of other text. A role
// whose summary or title couldn't be embedded is saved without a summary, and the next confirm tries again.
export async function prepareScoring(
  userId: string,
  profile: ConfirmedFields,
  saved: Saved,
  deps = preparingDeps,
  now = new Date(),
): Promise<Prepared> {
  const errors: string[] = [];
  const parsed: ResumeProfile | null = await deps.loadLatestResumeProfile(userId).catch((err) => {
    errors.push(`loading their resume failed: ${errorMessage(err)}`);
    return null;
  });
  const details = profileDetails(
    {
      level: profile.level,
      education: profile.education ?? null,
      experience: profile.experience ?? null,
      projects: profile.projects ?? null,
    },
    parsed,
  );
  const summaries = roleSummaries(profile.wanted_roles, candidateFacts(details, now));
  const text = profileText(details);
  const hash = profileHash(text);

  const titles = profile.wanted_roles.map((role) => roleTitleText(normaliseTitle(role)));
  const [stored, storedTitles, embeddedProfile] = await Promise.all([
    deps.embedRoleSummaries(summaries).then(
      (result) => {
        errors.push(...result.errors.map((error) => `embedding their role summaries failed: ${error}`));
        return result.stored;
      },
      (err) => {
        errors.push(`embedding their role summaries failed: ${errorMessage(err)}`);
        return new Set<string>();
      },
    ),
    deps.embedTitles(titles).then(
      (result) => {
        errors.push(...result.errors.map((error) => `embedding their role titles failed: ${error}`));
        return result.stored;
      },
      (err) => {
        errors.push(`embedding their role titles failed: ${errorMessage(err)}`);
        return new Set<string>();
      },
    ),
    hash === saved?.profile_hash
      ? false
      : deps
          .embedProfile(text)
          .then((embedding) => deps.saveProfileEmbedding(userId, embedding, hash))
          .then(
            () => true,
            (err) => {
              errors.push(`embedding their profile failed: ${errorMessage(err)}`);
              return false;
            },
          ),
  ]);

  const roles = profile.wanted_roles.map((title, i) => ({
    title,
    summary: stored.has(summaries[i]!) && storedTitles.has(titles[i]!) ? summaries[i]! : null,
  }));
  await deps.saveUserRoles(userId, roles);
  const before = new Map((saved?.wanted_roles ?? []).map((title, i) => [title, saved?.role_summaries?.[i] ?? null]));
  const summaryChanged = roles.some((role) => before.get(role.title) !== role.summary);
  return { changed: embeddedProfile || summaryChanged, errors };
}

// The users with a role whose summary isn't worked out: those whose roles were moved from profiles.wanted_roles by
// migration 0090, and any whose embedding failed when they confirmed.
async function loadUsersMissingSummaries(): Promise<string[]> {
  const { data, error } = await supabase.from("user_role_summaries").select("user_id").is("summary", null);
  if (error) throw new Error(`Could not load roles without a summary: ${error.message}`);
  return [...new Set(data.map((row) => row.user_id as string))];
}

// Works out the summaries scoring is missing, at the worker's start, so no run scores a role without one for long.
export async function fillMissingSummaries(
  loadUsers = loadUsersMissingSummaries,
  loadProfile: (userId: string) => Promise<unknown> = loadProfileForScoring,
  deps = preparingDeps,
): Promise<{ users: number; errors: string[] }> {
  const users = await loadUsers();
  const errors: string[] = [];
  for (const userId of users) {
    const profile = ScoringProfileSchema.safeParse(await loadProfile(userId));
    if (!profile.success) continue;
    const prepared = await prepareScoring(userId, profile.data, profile.data, deps);
    errors.push(...prepared.errors.map((error) => `user ${userId}: ${error}`));
  }
  return { users: users.length, errors };
}
