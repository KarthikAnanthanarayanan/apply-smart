import { supabase } from "../client.js";
import { inList, inListBatches } from "./inList.js";
import { allPages } from "./pages.js";

// What Postgres's \s matches (in an en_US.UTF-8 database): JavaScript's \s less the no-break spaces (U+00A0, U+2007,
// U+202F) and U+FEFF, so both sides give a title the same key.
const SPACES = /[\t\n\v\f\r \u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+/g;

// A title as custom_titles, job_matches.matched_title and every lookup key it: lower case, trimmed, each run of
// whitespace one space. normalise_title (migration 0063) does the same in the database:
// lower(regexp_replace(trim(title), '\s+', ' ', 'g')), whose trim takes off spaces only.
export function normaliseTitle(title: string): string {
  return title
    .replace(/^ +| +$/g, "")
    .replace(SPACES, " ")
    .toLowerCase();
}

// The distinct normalised titles of jobs still without a title embedding: of titles, or of every job when null.
export async function loadUnembeddedJobTitles(titles: string[] | null = null): Promise<string[]> {
  const rows = await allPages<{ title: string }>("unembedded job titles", (from, to) =>
    supabase.rpc("unembedded_job_titles", { p_titles: titles }).range(from, to),
  );
  return rows.map((row) => row.title);
}

// Gives every job without a title embedding whose normalised title is one of these its embedding. How many jobs got one.
export async function saveJobTitleEmbeddings(rows: { title: string; embedding: string }[]): Promise<number> {
  const { data, error } = await supabase.rpc("save_job_title_embeddings", {
    p_titles: rows.map((row) => row.title),
    p_embeddings: rows.map((row) => row.embedding),
  });
  if (error) throw new Error(`Could not save job title embeddings: ${error.message}`);
  return data as number;
}

// Which of these normalised titles custom_titles has.
export async function loadCustomTitles(titles: string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (const batch of inListBatches(titles)) {
    const { data, error } = await supabase.from("custom_titles").select("title").filter("title", "in", inList(batch));
    if (error) throw new Error(`Could not load custom titles: ${error.message}`);
    for (const row of data) known.add(row.title as string);
  }
  return known;
}

// Adds titles users chose to custom_titles with their embeddings. A title another save added first keeps its own.
export async function saveCustomTitles(rows: { title: string; embedding: string }[]): Promise<void> {
  const { error } = await supabase.from("custom_titles").upsert(rows, { onConflict: "title", ignoreDuplicates: true });
  if (error) throw new Error(`Could not save custom titles: ${error.message}`);
}

interface UntaggedTitle {
  title: string;
  unmatched_at: string | null; // when Gemini last found no standard title for it, null if never
}

// The distinct job titles with no title_synonyms row, leaving out those Gemini found no standard title for since since.
export async function loadUntaggedTitles(since: string): Promise<UntaggedTitle[]> {
  return allPages<UntaggedTitle>("untagged titles", (from, to) =>
    supabase.rpc("untagged_titles", { p_unmatched_since: since }).range(from, to),
  );
}

// Which of titles Gemini has found no standard title for (and cleansing hasn't forgotten yet): title -> when it last
// found none.
export async function loadUnmatchedTitles(titles: string[]): Promise<Map<string, string>> {
  const unmatched = new Map<string, string>();
  for (const batch of inListBatches(titles)) {
    const { data, error } = await supabase
      .from("titles")
      .select("title, unmatched_at")
      .filter("title", "in", inList(batch))
      .not("unmatched_at", "is", null);
    if (error) throw new Error(`Could not load unmatched titles: ${error.message}`);
    for (const row of data) unmatched.set(row.title as string, row.unmatched_at as string);
  }
  return unmatched;
}

// Which of titles already have an embedding.
export async function loadEmbeddedTitles(titles: string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (const batch of inListBatches(titles)) {
    const { data, error } = await supabase.from("titles").select("title").filter("title", "in", inList(batch)).not("embedding", "is", null);
    if (error) throw new Error(`Could not load title embeddings: ${error.message}`);
    for (const row of data) known.add(row.title as string);
  }
  return known;
}

// Sets each title's embedding, keeping when it was last unmatched.
export async function saveTitleEmbeddings(rows: { title: string; embedding: string }[]): Promise<void> {
  const { error } = await supabase.from("titles").upsert(rows, { onConflict: "title" });
  if (error) throw new Error(`saving embeddings failed: ${error.message}`);
}

// Marks titles Gemini has since found a standard title for as no longer unmatched. The error message of each batch
// that couldn't be saved.
export async function clearUnmatched(titles: string[]): Promise<string[]> {
  const errors: string[] = [];
  for (const batch of inListBatches(titles)) {
    const { error } = await supabase
      .from("titles")
      .update({ unmatched_at: null })
      .filter("title", "in", inList(batch))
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
  if (error) throw new Error(`Could not delete stale unmatched titles: ${error.message}`);
  const { count: cleared, error: clearError } = await supabase
    .from("titles")
    .update({ unmatched_at: null }, { count: "exact" })
    .lt("unmatched_at", cutoff);
  if (clearError) throw new Error(`Could not clear stale unmatched titles: ${clearError.message}`);
  return (deleted ?? 0) + (cleared ?? 0);
}
