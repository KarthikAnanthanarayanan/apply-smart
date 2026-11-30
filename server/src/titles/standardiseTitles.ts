import { countUnembeddedStandardTitles } from "../../../database/queries/standardTitles.js";
import { loadUntaggedTitles } from "../../../database/queries/titles.js";
import { classifyWithGemini } from "./classifyTitles.js";
import { linkBySimilarity } from "./similarity.js";
import { daysBefore } from "../shared/time.js";

const UNMATCHED_RETRY_DAYS = 7; // a title Gemini found nothing for is sent again after this long.

// Links each distinct job title not in title_synonyms yet, by similarity or after Gemini classifies it. A job's standard
// titles are its title's title_synonyms rows, so linking the title links its jobs.
export async function standardiseTitles(): Promise<string[]> {
  const errors: string[] = [];

  // Leaves out the titles Gemini found no standard title for within the last UNMATCHED_RETRY_DAYS.
  const untagged = await loadUntaggedTitles(
    new Date(daysBefore(Date.now(), UNMATCHED_RETRY_DAYS)).toISOString(),
  );
  if (untagged.length === 0) return errors;

  // Standard titles are embedded by the nightly embed-missing step, which runs after this one.
  const unembeddedStandardTitles = await countUnembeddedStandardTitles();

  // Titles Gemini found nothing for before go back to Gemini, so similarity never overrules its "no match".
  const triedBefore = untagged.filter((t) => t.unmatched_at !== null).map((t) => t.title);
  const untried = untagged.filter((t) => t.unmatched_at === null).map((t) => t.title);
  // With some standard titles unembedded the closest one found could be the wrong one, so Gemini takes them all.
  const { linked, uncertain } =
    unembeddedStandardTitles === 0
      ? await linkBySimilarity(untried, errors)
      : { linked: new Map<string, string[]>(), uncertain: untried };
  const forGemini = [...uncertain, ...triedBefore];

  const classified =
    forGemini.length > 0 ? (await classifyWithGemini(forGemini, errors)).size : 0;

  console.log(
    `Tagged ${linked.size + classified}/${untagged.length} untagged titles: ${linked.size}/${untried.length} by similarity, ${classified}/${forGemini.length} by Gemini`,
  );

  return errors;
}
