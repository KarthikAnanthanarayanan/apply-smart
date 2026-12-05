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
