import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../database/queries/titles.js";
import { embedNew, embedTitles } from "../ai/embeddings/embeddings.js";
import { queryText, toVector } from "../ai/embeddings/texts.js";
import { embedContent } from "../ai/llm/client/embed.js";
import type { ResumeProfile } from "../resumes/profile.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query } from "../shared/database.js";
import { errorMessage } from "../shared/errors.js";
import { personGrade } from "./factChecks.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema, type ScoringProfile } from "./profileText.js";
import { cleanTitle, GRADE_WORDS, summaryText } from "./signals.js";

// What a scoring run compares, made when the user confirms their profile so the run itself is SQL and calls no AI:
// each role's summary (signals.ts: the role, its field and the user's grade) in role_summaries and its title
// (cleanTitle) in title_embeddings, each with its embedding, made once for every user with it; the user's roles with
// their summaries on their profile, in their order; and the embedding of their profile's text.

// What role_summaries or title_embeddings has after embedding: every error said, none of them on a failure.
const storedAfter = (errors: string[], what: string, embedding: Promise<{ errors: string[]; stored: Set<string> }>) =>
  embedding.then(
    (result) => {
      errors.push(...result.errors.map((error) => `embedding their ${what} failed: ${error}`));
      return result.stored;
    },
    (err) => {
      errors.push(`embedding their ${what} failed: ${errorMessage(err)}`);
      return new Set<string>();
    },
  );

// Makes what scoring compares for the user's confirmed profile, embedding only what's new: a summary role_summaries
// doesn't have, a title title_embeddings doesn't, and the profile's text when its embedding is of other text. A role
// whose summary or title couldn't be embedded is saved without a summary, and the next confirm tries again. changed: a
// role's summary or the profile's embedding is new, so the user's matches change with it.
// saved: the roles' summaries and the profile embedding's hash saved before. onDemand: the user is waiting on it.
export async function prepareScoring(
  userId: string,
  profile: Pick<ScoringProfile, "wanted_roles" | "level"> & Partial<Pick<ScoringProfile, "education" | "experience" | "projects">>,
  saved: { wanted_roles?: string[] | null; role_summaries?: (string | null)[] | null; profile_hash?: string | null } | null,
  onDemand: boolean,
): Promise<{ changed: boolean; errors: string[] }> {
  const errors: string[] = [];
  const parsed: ResumeProfile | null = await loadLatestResumeProfile(userId).catch((err) => {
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
  // Each role's summary, in the user's order, at their grade: a role written two ways that normalise alike has one.
  const normalised = [...new Set(profile.wanted_roles.map(normaliseTitle).filter(Boolean))];
  const grade = personGrade({ level: details.level, yearsExperience: details.years_experience }, normalised);
  const summaryOf = new Map(normalised.map((title) => [title, summaryText(title, GRADE_WORDS[grade] ?? "any")]));
  const summaries = profile.wanted_roles.map((role) => summaryOf.get(normaliseTitle(role))!);
  const text = profileText(details);
  const hash = profileHash(text);

  const titles = profile.wanted_roles.map((role) => cleanTitle(normaliseTitle(role)));
  const [stored, storedTitles, embeddedProfile] = await Promise.all([
    // A summary is embedded only when it's new: the first user with it confirming their profile embeds it, once, as job
    // summaries are, so the two compare.
    storedAfter(errors, "role summaries", embedNew(summaries, "role_summaries", "summary", "role summaries", null, onDemand)),
    storedAfter(errors, "role titles", embedTitles(titles, null, onDemand)),
    hash === saved?.profile_hash
      ? false
      : // The query job contents are compared with.
        embedContent([queryText(text)], onDemand)
          .then(([vector]) =>
            query("update profiles set profile_embedding = $2, profile_hash = $3 where id = $1", [userId, toVector(vector!), hash]),
          )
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
  await query("update profiles set wanted_roles = $2::text[], role_summaries = $3::text[] where id = $1", [
    userId,
    roles.map((role) => role.title),
    roles.map((role) => role.summary),
  ]);
  const before = new Map((saved?.wanted_roles ?? []).map((title, i) => [title, saved?.role_summaries?.[i] ?? null]));
  const summaryChanged = roles.some((role) => before.get(role.title) !== role.summary);
  return { changed: embeddedProfile || summaryChanged, errors };
}

// Works out the summaries scoring is missing, at the worker's start, so no run scores a role without one for long: of the
// users with a role whose summary isn't worked out, any whose embedding failed when they confirmed, or whose summaries
// a migration cleared.
export async function fillMissingSummaries(): Promise<{ users: number; errors: string[] }> {
  const { rows } = await query<{ id: string }>("select id from profiles where array_position(role_summaries, null) is not null", []);
  const users = rows.map((row) => row.id);
  const errors: string[] = [];
  for (const userId of users) {
    const profile = ScoringProfileSchema.safeParse(await loadProfileForScoring(userId));
    if (!profile.success) continue;
    const prepared = await prepareScoring(userId, profile.data, profile.data, false);
    errors.push(...prepared.errors.map((error) => `user ${userId}: ${error}`));
  }
  return { users: users.length, errors };
}
