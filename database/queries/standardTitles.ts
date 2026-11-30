import { supabase } from "../client.js";
import { allPages } from "./pages.js";

const PAGE_SIZE = 1_000;
const UNEMBEDDED_PAGE_SIZE = 500; // rows read per page while looking for ones to embed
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
  const titles: StandardTitle[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("standard_titles")
      .select("id, name")
      .order("name")
      .range(from, from + PAGE_SIZE - 1);
    if (error)
      throw new Error(`Could not load standard titles: ${error.message}`);

    titles.push(...(data as StandardTitle[]));
    if (data.length < PAGE_SIZE) break;
  }
  return titles;
}

export async function loadAllStandardTitles() {
  return allPages<{ id: string; name: string; esco_synonyms: string[]; embedded: boolean }>((from) =>
    supabase.from("standard_titles").select("id, name, esco_synonyms, embedded:embedding").order("id").range(from, from + 999),
  );
}

export async function countUnembeddedStandardTitles(): Promise<number> {
  const { count, error } = await supabase
    .from("standard_titles")
    .select("id", { count: "exact", head: true })
    .is("embedding", null);
  if (error)
    throw new Error(`Could not count standard titles: ${error.message}`);
  return count ?? 0;
}

// Saves embeddings by id, as "[0.1,0.2,...]".
export async function saveStandardTitleEmbeddings(
  ids: string[],
  embeddings: string[],
): Promise<void> {
  const { error } = await supabase.rpc("set_standard_title_embeddings", {
    p_ids: ids,
    p_embeddings: embeddings,
  });
  if (error) throw new Error(`saving embeddings failed: ${error.message}`);
}

// Which of titles already have a title_embeddings row.
export async function loadEmbeddedTitles(titles: string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("title_embeddings")
      .select("title")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE));
    if (error)
      throw new Error(`Could not load title embeddings: ${error.message}`);
    for (const row of data) known.add(row.title as string);
  }
  return known;
}

export async function saveTitleEmbeddings(
  rows: { title: string; embedding: string }[],
): Promise<void> {
  const { error } = await supabase.from("title_embeddings").upsert(
    rows,
    { onConflict: "title", ignoreDuplicates: true },
  );
  if (error) throw new Error(`saving embeddings failed: ${error.message}`);
}

// Reads every row of table with no embedding, by id, so rows embedded meanwhile don't shift the pages.
export async function forEachUnembedded(
  table: string,
  columns: string,
  onPage: (rows: unknown[]) => void,
): Promise<void> {
  for (let after: string | null = null; ; ) {
    let query = supabase.from(table).select(columns).is("embedding", null);
    if (after) query = query.gt("id", after);
    const { data, error } = await query.order("id").limit(UNEMBEDDED_PAGE_SIZE);
    if (error) throw new Error(`Could not load ${table}: ${error.message}`);
    const rows = data as unknown as { id: string }[];
    onPage(rows);
    if (rows.length < UNEMBEDDED_PAGE_SIZE) break;
    after = rows[rows.length - 1]!.id;
  }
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
