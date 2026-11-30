import { supabase } from "../client.js";
import { allPages } from "./pages.js";

const LOOKUP_BATCH_SIZE = 100; // titles per .in() filter, keeps the request URL short.

// The titles Gemini found no standard title for since since.
export async function loadRecentlyUnmatched(
  titles: string[],
  since: string,
): Promise<Set<string>> {
  const recent = new Set<string>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("unmatched_titles")
      .select("title")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE))
      .gte("last_tried", since);
    if (error)
      throw new Error(`Could not load unmatched titles: ${error.message}`);
    for (const row of data) recent.add(row.title as string);
  }
  return recent;
}

// The titles Gemini has ever found no standard title for.
export async function loadUnmatched(titles: string[]): Promise<Set<string>> {
  const unmatched = new Set<string>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("unmatched_titles")
      .select("title")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE));
    if (error)
      throw new Error(`Could not load unmatched titles: ${error.message}`);
    for (const row of data) unmatched.add(row.title as string);
  }
  return unmatched;
}

// The error message of each batch that couldn't be deleted.
export async function deleteUnmatched(titles: string[]): Promise<string[]> {
  const errors: string[] = [];
  for (let from = 0; from < titles.length; from += LOOKUP_BATCH_SIZE) {
    const { error } = await supabase
      .from("unmatched_titles")
      .delete()
      .in("title", titles.slice(from, from + LOOKUP_BATCH_SIZE));
    if (error) errors.push(error.message);
  }
  return errors;
}

export async function deleteUnmatchedTriedBefore(cutoff: string): Promise<number> {
  const { count: deleted, error } = await supabase
    .from("unmatched_titles")
    .delete({ count: "exact" })
    .lt("last_tried", cutoff);
  if (error)
    throw new Error(`Could not delete stale unmatched titles: ${error.message}`);
  return deleted ?? 0;
}

export async function loadAllUnmatched(): Promise<string[]> {
  return (
    await allPages<{ title: string }>((from) =>
      supabase.from("unmatched_titles").select("title").order("title").range(from, from + 999),
    )
  ).map((r) => r.title);
}
