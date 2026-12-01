import { supabase } from "../client.js";
import { inList, inListBatches } from "./inList.js";
import { allPages } from "./pages.js";

// title_synonyms.title is stored lower-cased and trimmed.
export function normaliseTitle(title: string): string {
  return title.trim().toLowerCase();
}

export type TitleMapping = Map<string, string[]>; // customTitle -> standardTitle ids

// Populates above map for customTitles entered
export async function lookupStandardTitleIds(
  titles: string[],
): Promise<TitleMapping> {
  const ranked = new Map<string, { id: string; rank: number }[]>();
  for (const batch of inListBatches(titles)) {
    const { data, error } = await supabase
      .from("title_synonyms")
      .select("title, standard_title_id, rank")
      .filter("title", "in", inList(batch));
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
  return allPages<{ title: string; standard_title_id: string; rank: number }>("title synonyms", (from, to) =>
    supabase.from("title_synonyms").select("title, standard_title_id, rank").order("title").order("standard_title_id").range(from, to),
  );
}
