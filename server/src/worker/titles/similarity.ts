import { supabase } from "../../../../database/queries/client.js";
import { saveRows } from "../../../../database/queries/saveRows.js";
import { getSetting, setSetting, SIMILARITY_LINKED_AT } from "../../../../database/queries/settings.js";
import type { TitleMapping } from "../../../../database/queries/titleSynonyms.js";
import { embedTitles } from "../../embeddings/embeddings.js";
import { errorMessage } from "../../errors.js";

const MAX_STANDARD_TITLES = 5; // as many as Gemini may give a title
const LOOKUP_BATCH_SIZE = 100; // titles per nearest_standard_titles call

// Conservative starting values, not yet tuned: npm run titles:tune compares them with Gemini's answers once every
// standard title is embedded (see the README's "Title tagging" section).
const SIMILARITY_THRESHOLDS = {
  minSimilarity: 0.8, // the closest standard title must be at least this similar
  minMargin: 0.03, // and this far ahead of the runner-up
};

export interface Neighbour {
  standard_title_id: string;
  similarity: number;
}

// The standard title ids to link a title to, closest first, or null when the closest isn't clearly right. Later ones are
// added while they're as similar as a confident link needs.
export function decideLink(
  neighbours: Neighbour[],
  thresholds = SIMILARITY_THRESHOLDS,
): string[] | null {
  const sorted = [...neighbours].sort((a, b) => b.similarity - a.similarity);
  const [best, runnerUp] = sorted;
  if (!best || best.similarity < thresholds.minSimilarity) return null;
  if (runnerUp && best.similarity - runnerUp.similarity < thresholds.minMargin) return null;
  return sorted
    .filter((n) => n.similarity >= thresholds.minSimilarity)
    .slice(0, MAX_STANDARD_TITLES)
    .map((n) => n.standard_title_id);
}

// Embedding and database calls, passed in so tests can run without Gemini or the database.
export interface SimilarityDeps {
  embedTitles: (titles: string[]) => Promise<{ errors: string[] }>;
  nearest: (titles: string[]) => Promise<Map<string, Neighbour[]>>;
  save: (rows: Record<string, string | number>[]) => Promise<string | null>;
  recordLinked: () => Promise<void>;
}

const databaseDeps: SimilarityDeps = {
  embedTitles,
  nearest: loadNearest,
  save: (rows) => saveRows("title_synonyms", rows, "title,standard_title_id"),
  recordLinked: async () => {
    if ((await getSetting(SIMILARITY_LINKED_AT)) === null)
      await setSetting(SIMILARITY_LINKED_AT, new Date().toISOString());
  },
};

// Links the titles whose embedding is confidently closest to a standard title, saving them to title_synonyms so later
// lookups are free. The rest, and any that couldn't be embedded, are returned as uncertain for Gemini.
export async function linkBySimilarity(
  titles: string[],
  errors: string[],
  deps: SimilarityDeps = databaseDeps,
  thresholds = SIMILARITY_THRESHOLDS,
): Promise<{ linked: TitleMapping; uncertain: string[] }> {
  const linked: TitleMapping = new Map();
  if (titles.length === 0) return { linked, uncertain: [] };

  // Not fatal: a title that couldn't be embedded goes to Gemini.
  const embedded = await deps.embedTitles(titles);
  for (const warning of embedded.errors) console.warn(warning);
  const nearest = await deps.nearest(titles);

  for (const title of titles) {
    const ids = decideLink(nearest.get(title) ?? [], thresholds);
    if (ids) linked.set(title, ids);
  }

  // Recorded before the links are saved, so no similarity link is ever saved unrecorded.
  if (linked.size > 0) {
    try {
      await deps.recordLinked();
    } catch (err) {
      errors.push(`recording similarity links failed: ${errorMessage(err)}`);
      return { linked: new Map(), uncertain: titles };
    }
  }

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
export async function loadNearest(
  titles: string[],
): Promise<Map<string, Neighbour[]>> {
  const nearest = new Map<string, Neighbour[]>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase.rpc("nearest_standard_titles", {
      p_titles: titles.slice(start, start + LOOKUP_BATCH_SIZE),
      p_k: MAX_STANDARD_TITLES + 1,
    });
    if (error)
      throw new Error(`Could not find nearest standard titles: ${error.message}`);
    for (const row of data as (Neighbour & { title: string })[]) {
      nearest.set(row.title, [
        ...(nearest.get(row.title) ?? []),
        { standard_title_id: row.standard_title_id, similarity: row.similarity },
      ]);
    }
  }
  return nearest;
}
