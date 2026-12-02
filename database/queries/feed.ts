import { supabase } from "../client.js";

export interface JobFilterArgs {
  p_standard_titles: string[] | null;
  p_remote: boolean | null;
  p_state: string | null;
  p_title_patterns: string[] | null;
  p_company: string | null;
  p_words: string[] | null;
}

export interface FeedRow {
  job_id: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
  apply_url: string | null;
  last_updated: string;
}

export async function loadFeedRows(
  filters: JobFilterArgs,
  limit: number,
  after: [string, string] | null,
): Promise<FeedRow[]> {
  const { data, error } = await supabase.rpc("feed_jobs", {
    p_limit: limit,
    p_after_updated: after?.[0] ?? null,
    p_after_id: after?.[1] ?? null,
    ...filters,
  });
  if (error) throw new Error(`Could not load jobs: ${error.message}`);
  return data as FeedRow[];
}

export async function countFeed(filters: JobFilterArgs): Promise<number> {
  const { data, error } = await supabase.rpc("feed_count", { ...filters });
  if (error) throw new Error(`Could not count jobs: ${error.message}`);
  return Number(data);
}

export interface PhraseRow {
  phrase: string;
  kind: "role" | "company";
  id: string;
  label: string;
}

export async function searchPhrases(phrases: string[]): Promise<PhraseRow[]> {
  if (phrases.length === 0) return [];
  const { data, error } = await supabase.rpc("search_phrases", { p_phrases: phrases });
  if (error) throw new Error(`Could not look up search words: ${error.message}`);
  return data as PhraseRow[];
}

export async function countRows(table: "companies" | "standard_titles"): Promise<number> {
  const { count, error } = await supabase.from(table).select("id", { count: "exact", head: true });
  if (error) throw new Error(`Could not count ${table}: ${error.message}`);
  return count ?? 0;
}
