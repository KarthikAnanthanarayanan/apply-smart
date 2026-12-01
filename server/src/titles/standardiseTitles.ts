import { countUnembeddedStandardTitles } from "../../../database/queries/standardTitles.js";
import { loadUntaggedTitles } from "../../../database/queries/titles.js";
import type { TitleMapping } from "../../../database/queries/titleSynonyms.js";
import { classifyWithGemini } from "./classifyTitles.js";
import { linkBySimilarity } from "./similarity.js";
import { daysBefore } from "../shared/time.js";

export const UNMATCHED_RETRY_DAYS = 7; // a title Gemini found nothing for is sent again after this long.

// Embedding, Gemini and database calls, passed in so tests can run without them.
export interface LinkingDeps {
  countUnembeddedStandardTitles: () => Promise<number>;
  linkBySimilarity: (
    titles: string[],
    errors: string[],
  ) => Promise<{ linked: TitleMapping; uncertain: string[] }>;
  classifyWithGemini: (titles: string[], errors: string[]) => Promise<TitleMapping>;
}

export const linkingDeps: LinkingDeps = {
  countUnembeddedStandardTitles,
  linkBySimilarity: (titles, errors) => linkBySimilarity(titles, errors),
  classifyWithGemini,
};

// Links titles with no title_synonyms row, job titles and user roles alike: by similarity where it's sure, the rest by
// Gemini. triedBefore are those Gemini found no standard title for before, untried the others.
export async function linkNewTitles(
  untried: string[],
  triedBefore: string[],
  errors: string[],
  deps: LinkingDeps = linkingDeps,
): Promise<{ bySimilarity: TitleMapping; byGemini: TitleMapping; sentToGemini: number }> {
  // Standard titles are embedded by the nightly embed-missing step, which runs after this one.
  const unembeddedStandardTitles = await deps.countUnembeddedStandardTitles();

  // With some standard titles unembedded the closest one found could be the wrong one, so Gemini takes them all.
  const { linked, uncertain } =
    unembeddedStandardTitles === 0
      ? await deps.linkBySimilarity(untried, errors)
      : { linked: new Map<string, string[]>(), uncertain: untried };
  const forGemini = [...uncertain, ...triedBefore];

  const byGemini =
    forGemini.length > 0 ? await deps.classifyWithGemini(forGemini, errors) : new Map<string, string[]>();
  return { bySimilarity: linked, byGemini, sentToGemini: forGemini.length };
}

// Links each distinct job title not in title_synonyms yet, by similarity or after Gemini classifies it. A job's standard
// titles are its title's title_synonyms rows, so linking the title links its jobs.
export async function standardiseTitles(): Promise<string[]> {
  const errors: string[] = [];

  // Leaves out the titles Gemini found no standard title for within the last UNMATCHED_RETRY_DAYS.
  const untagged = await loadUntaggedTitles(
    new Date(daysBefore(Date.now(), UNMATCHED_RETRY_DAYS)).toISOString(),
  );
  if (untagged.length === 0) return errors;

  // Titles Gemini found nothing for before go back to Gemini, so similarity never overrules its "no match".
  const triedBefore = untagged.filter((t) => t.unmatched_at !== null).map((t) => t.title);
  const untried = untagged.filter((t) => t.unmatched_at === null).map((t) => t.title);
  const { bySimilarity, byGemini, sentToGemini } = await linkNewTitles(untried, triedBefore, errors);

  console.log(
    `Tagged ${bySimilarity.size + byGemini.size}/${untagged.length} untagged titles: ${bySimilarity.size}/${untried.length} by similarity, ${byGemini.size}/${sentToGemini} by Gemini`,
  );

  return errors;
}
