import { supabase } from "../client.js";
import { allPages } from "./pages.js";

const LOOKUP_BATCH_SIZE = 100; // values per .in() filter, keeps the request URL short

export interface StandardTitle {
  id: string;
  name: string;
}

export interface Neighbour {
  standard_title_id: string;
  similarity: number;
}

// Loads all standard title from standard_titles lib
export async function loadStandardTitles(): Promise<StandardTitle[]> {
  return allPages<StandardTitle>("standard titles", (from, to) =>
    supabase.from("standard_titles").select("id, name").order("name").range(from, to),
  );
}

// title -> its closest k standard titles, closest first.
export async function loadNearestStandardTitles(
  titles: string[],
  k: number,
): Promise<Map<string, Neighbour[]>> {
  const nearest = new Map<string, Neighbour[]>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase.rpc("nearest_standard_titles", {
      p_titles: titles.slice(start, start + LOOKUP_BATCH_SIZE),
      p_k: k,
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
