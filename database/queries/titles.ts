import { supabase } from "../client.js";
import { inList, inListBatches } from "./inList.js";
import { allPages } from "./pages.js";

// What Postgres's \s matches in Supabase's database (ICU locale en-US): JavaScript's \s less U+FEFF, plus the
// separators U+001C to U+001F and U+0085, so both sides give a title the same key.
const SPACES = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;

// A title as custom_titles and every lookup key it: lower case, trimmed, each run of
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

// Which of these role summaries (signals.ts) role_summaries has.
export async function loadRoleSummaries(summaries: string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (const batch of inListBatches(summaries)) {
    const { data, error } = await supabase.from("role_summaries").select("summary").filter("summary", "in", inList(batch));
    if (error) throw new Error(`Could not load role summaries: ${error.message}`);
    for (const row of data) known.add(row.summary as string);
  }
  return known;
}

// Adds role summaries to role_summaries with their embeddings. A summary another save added first keeps its own.
export async function saveRoleSummaries(rows: { summary: string; embedding: string }[]): Promise<void> {
  const { error } = await supabase.from("role_summaries").upsert(rows, { onConflict: "summary", ignoreDuplicates: true });
  if (error) throw new Error(`Could not save role summaries: ${error.message}`);
}
