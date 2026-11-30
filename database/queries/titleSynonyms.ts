import { supabase } from "../client.js";
import { allPages } from "./pages.js";

const LOOKUP_BATCH_SIZE = 100; // max per lookup

// title_synonyms.title is stored lower-cased and trimmed.
export function normaliseTitle(title: string): string {
  return title.trim().toLowerCase();
}

export type TitleMapping = Map<string, string[]>; // customTitle -> standardTitle ids

// Populates above map for customTitles entered
export async function lookupStandardSynonyms(
  titles: string[],
): Promise<TitleMapping> {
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
    [...ranked].map(([title, ids]) => [
      title,
      ids.sort((a, b) => a.rank - b.rank).map((s) => s.id),
    ]),
  );
}

export async function loadAllTitleSynonyms() {
  return allPages<{ title: string; standard_title_id: string; rank: number }>((from) =>
    supabase.from("title_synonyms").select("title, standard_title_id, rank").order("title").order("standard_title_id").range(from, from + 999),
  );
}
