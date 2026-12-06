import { supabase } from "../client.js";
import { inList, inListBatches } from "./inList.js";

// What Postgres's \s matches in Supabase's database (ICU locale en-US): JavaScript's \s less U+FEFF, plus the
// separators U+001C to U+001F and U+0085, so both sides give a title the same key.
const SPACES = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;

// A title as every lookup keys it: lower case, trimmed, each run of whitespace one space, as
// lower(regexp_replace(trim(title), '\s+', ' ', 'g')) does in the database, whose trim takes off spaces only.
export function normaliseTitle(title: string): string {
  return title
    .replace(/^ +| +$/g, "")
    .replace(SPACES, " ")
    .toLowerCase();
}

// Which of these texts a table keyed by text (role_summaries by summary, title_embeddings by title) has.
async function loadStored(table: string, key: string, texts: string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (const batch of inListBatches(texts)) {
    const { data, error } = await supabase.from(table).select(key).filter(key, "in", inList(batch));
    if (error) throw new Error(`Could not load ${table}: ${error.message}`);
    for (const row of data as unknown as Record<string, string>[]) known.add(row[key]!);
  }
  return known;
}

// Adds texts with their embeddings to such a table. A text another save added first keeps its own.
async function saveStored(table: string, key: string, rows: Record<string, string>[]): Promise<void> {
  const { error } = await supabase.from(table).upsert(rows, { onConflict: key, ignoreDuplicates: true });
  if (error) throw new Error(`Could not save ${table}: ${error.message}`);
}

// Which of these role summaries (signals.ts) role_summaries has.
export const loadRoleSummaries = (summaries: string[]) => loadStored("role_summaries", "summary", summaries);

// Adds role summaries to role_summaries with their embeddings.
export const saveRoleSummaries = (rows: { summary: string; embedding: string }[]) => saveStored("role_summaries", "summary", rows);

// Which of these titles (signals.ts: jobTitleText, roleTitleText) title_embeddings has.
export const loadTitleEmbeddings = (titles: string[]) => loadStored("title_embeddings", "title", titles);

// Adds titles to title_embeddings with their embeddings.
export const saveTitleEmbeddings = (rows: { title: string; embedding: string }[]) => saveStored("title_embeddings", "title", rows);
