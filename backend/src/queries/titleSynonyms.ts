import { supabase } from "./client.js";

const LOOKUP_BATCH_SIZE = 100; // titles per .in() filter, keeps the request URL short.

// raw title -> ids of its standard titles, best first
export type TitleMapping = Map<string, string[]>;

// Looks up each title (lower-cased and trimmed, as title_synonyms stores them) in title_synonyms:
// custom_title -> [standard_title_id, ...] ordered by rank. Titles with no synonyms are left out.
export async function lookupStandardSynonyms(titles: string[]): Promise<TitleMapping> {
  const ranked = new Map<string, { id: string; rank: number }[]>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("title_synonyms")
      .select("title, standard_title_id, rank")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE));
    if (error)
      throw new Error(`Could not look up title synonyms: ${error.message}`);

    for (const row of data) {
      const title = row.title as string;
      ranked.set(title, [
        ...(ranked.get(title) ?? []),
        { id: row.standard_title_id as string, rank: row.rank as number },
      ]);
    }
  }
  return new Map(
    [...ranked].map(([title, ids]) => [title, ids.sort((a, b) => a.rank - b.rank).map((s) => s.id)]),
  );
}
