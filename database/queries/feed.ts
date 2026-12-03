import { supabase } from "../client.js";

export interface JobFilterArgs {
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
  feed_rank: number;
}

export async function loadFeedRows(filters: JobFilterArgs, limit: number, after: [number, string, string] | null): Promise<FeedRow[]> {
  const { data, error } = await supabase.rpc("feed_jobs", {
    p_limit: limit,
    p_after_rank: after?.[0] ?? null,
    p_after_updated: after?.[1] ?? null,
    p_after_id: after?.[2] ?? null,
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

export async function countRows(table: "standard_titles"): Promise<number> {
  const { count, error } = await supabase.from(table).select("id", { count: "exact", head: true });
  if (error) throw new Error(`Could not count ${table}: ${error.message}`);
  return count ?? 0;
}

// Companies hiring for themselves: recruitment agencies and job aggregators aren't counted as employers.
export async function countEmployers(): Promise<number> {
  const { count, error } = await supabase.from("companies").select("id", { count: "exact", head: true }).eq("intermediary", false);
  if (error) throw new Error(`Could not count employers: ${error.message}`);
  return count ?? 0;
}
