import { supabase } from "../client.js";
import { allPages } from "./pages.js";

const LOOKUP_BATCH_SIZE = 100; // titles per .in() filter, keeps the request URL short.

export interface UntaggedTitle {
  title: string;
  unmatched_at: string | null; // when Gemini last found no standard title for it, null if never
}

// The distinct job titles with no title_synonyms row, leaving out those Gemini found no standard title for since since.
export async function loadUntaggedTitles(since: string): Promise<UntaggedTitle[]> {
  return allPages<UntaggedTitle>((from) =>
    supabase.rpc("untagged_titles", { p_unmatched_since: since }).range(from, from + 999),
  );
}

// Which of titles Gemini has found no standard title for (and cleansing hasn't forgotten yet).
export async function loadUnmatchedTitles(titles: string[]): Promise<Set<string>> {
  const unmatched = new Set<string>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("titles")
      .select("title")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE))
      .not("unmatched_at", "is", null);
    if (error)
      throw new Error(`Could not load unmatched titles: ${error.message}`);
    for (const row of data) unmatched.add(row.title as string);
  }
  return unmatched;
}

// Which of titles already have an embedding.
export async function loadEmbeddedTitles(titles: string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("titles")
      .select("title")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE))
      .not("embedding", "is", null);
    if (error)
      throw new Error(`Could not load title embeddings: ${error.message}`);
    for (const row of data) known.add(row.title as string);
  }
  return known;
}

// Sets each title's embedding, keeping when it was last unmatched.
export async function saveTitleEmbeddings(
  rows: { title: string; embedding: string }[],
): Promise<void> {
  const { error } = await supabase
    .from("titles")
    .upsert(rows, { onConflict: "title" });
  if (error) throw new Error(`saving embeddings failed: ${error.message}`);
}

// Marks titles Gemini has since found a standard title for as no longer unmatched. The error message of each batch
// that couldn't be saved.
export async function clearUnmatched(titles: string[]): Promise<string[]> {
  const errors: string[] = [];
  for (let from = 0; from < titles.length; from += LOOKUP_BATCH_SIZE) {
    const { error } = await supabase
      .from("titles")
      .update({ unmatched_at: null })
      .in("title", titles.slice(from, from + LOOKUP_BATCH_SIZE))
      .not("unmatched_at", "is", null);
    if (error) errors.push(error.message);
  }
  return errors;
}

// Forgets that Gemini found no standard title for the titles it last tried before cutoff, deleting those that have no
// embedding to keep either. How many were forgotten.
export async function forgetUnmatchedBefore(cutoff: string): Promise<number> {
  const { count: deleted, error } = await supabase
    .from("titles")
    .delete({ count: "exact" })
    .lt("unmatched_at", cutoff)
    .is("embedding", null);
  if (error)
    throw new Error(`Could not delete stale unmatched titles: ${error.message}`);
  const { count: cleared, error: clearError } = await supabase
    .from("titles")
    .update({ unmatched_at: null }, { count: "exact" })
    .lt("unmatched_at", cutoff);
  if (clearError)
    throw new Error(`Could not clear stale unmatched titles: ${clearError.message}`);
  return (deleted ?? 0) + (cleared ?? 0);
}

export async function loadAllUnmatched(): Promise<string[]> {
  return (
    await allPages<{ title: string }>((from) =>
      supabase.from("titles").select("title").not("unmatched_at", "is", null).order("title").range(from, from + 999),
    )
  ).map((r) => r.title);
}
