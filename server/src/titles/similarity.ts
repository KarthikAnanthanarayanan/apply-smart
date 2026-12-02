import {
  loadNearestStandardTitles,
  type Neighbour,
} from "../../../database/queries/standardTitles.js";
import { saveRows } from "../../../database/queries/saveRows.js";
import type { TitleMapping } from "../../../database/queries/titleSynonyms.js";
import { embedTitles } from "../ai/embeddings/embeddings.js";

const MAX_STANDARD_TITLES = 5; // max titles mapped to each customTitle

// Thresholds that will change based on calibration
const SIMILARITY_THRESHOLDS = {
  minSimilarity: 0.84, // the closest standard title must be at least this similar
  minMargin: 0.04, // and this far ahead of the runner-up
};

// Decides if at least one standard title is enough to link to a custom one
export function decideLink(
  neighbours: Neighbour[],
  thresholds = SIMILARITY_THRESHOLDS,
): string[] | null {
  const sorted = [...neighbours].sort((a, b) => b.similarity - a.similarity);
  const [best, runnerUp] = sorted;
  if (!best || best.similarity < thresholds.minSimilarity) return null;
  if (runnerUp && best.similarity - runnerUp.similarity < thresholds.minMargin)
    return null;
  return sorted
    .filter((n) => n.similarity >= thresholds.minSimilarity)
    .slice(0, MAX_STANDARD_TITLES)
    .map((n) => n.standard_title_id);
}

// Embedding and database calls, passed in so tests can run without Gemini or the database.
export const similarityDeps = {
  embedTitles,
  nearest: loadNearest,
  save: (rows: Record<string, string | number>[]) =>
    saveRows("title_synonyms", rows, "title,standard_title_id"),
};

// links customTitles with standardTitles that are really close in similarlity
// use scrap table and then match them in link_table
export async function linkBySimilarity(
  titles: string[],
  errors: string[],
  deps = similarityDeps,
  thresholds = SIMILARITY_THRESHOLDS,
): Promise<{ linked: TitleMapping; uncertain: string[] }> {
  const linked: TitleMapping = new Map();
  if (titles.length === 0) return { linked, uncertain: [] };

  const embedded = await deps.embedTitles(titles); // saves mappings to scrap table titles
  for (const warning of embedded.errors) console.warn(warning);
  const nearest = await deps.nearest(titles); // does the math by taking the difference of customTitle and standardTitles in Neighbour objs

  for (const title of titles) {
    const ids = decideLink(nearest.get(title) ?? [], thresholds);
    if (ids) linked.set(title, ids); // custom_id : standard_id_1, ... IF CONFIDENT
  }

  // Save the mappings to synoyms table!
  const saveError = await deps.save(
    [...linked].flatMap(([title, ids]) =>
      ids.map((standard_title_id, i) => ({
        title,
        standard_title_id,
        rank: i + 1,
      })),
    ),
  );
  if (saveError) errors.push(`saving similarity links failed: ${saveError}`);

  return { linked, uncertain: titles.filter((title) => !linked.has(title)) };
}

// title -> its closest standard titles, closest first. One more than we'd link, so the runner-up is known.
export function loadNearest(
  titles: string[],
): Promise<Map<string, Neighbour[]>> {
  return loadNearestStandardTitles(titles, MAX_STANDARD_TITLES + 1);
}
