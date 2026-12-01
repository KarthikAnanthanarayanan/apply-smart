import { supabase } from "../client.js";

export interface MatchRow {
  job_id: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
  apply_url: string | null;
  last_updated: string;
  match_score: number;
  reasons: string[];
  checks: string[];
  status: string | null;
  scored_at: string;
}

export async function loadMatchRows({
  userId,
  status,
  limit,
  after,
}: {
  userId: string;
  status: string | null;
  limit: number;
  after: [number, string, string] | null;
}): Promise<MatchRow[]> {
  const { data, error } = await supabase.rpc("list_matches", {
    p_user_id: userId,
    p_status: status,
    p_limit: limit,
    p_after_score: after?.[0] ?? null,
    p_after_scored_at: after?.[1] ?? null,
    p_after_job_id: after?.[2] ?? null,
  });
  if (error) throw new Error(`Could not load matches: ${error.message}`);
  return data as MatchRow[];
}

// Unscored jobs linked to the titles, up to maxRank.
export async function loadMatchCandidates(
  userId: string,
  titles: string[],
  state: string,
  maxRank: number,
  limit: number,
): Promise<unknown[]> {
  const { data, error } = await supabase.rpc("match_candidates", {
    p_user_id: userId,
    p_titles: titles,
    p_state: state,
    p_max_rank: maxRank,
    p_limit: limit,
  });
  if (error) throw new Error(`Could not load match candidates: ${error.message}`);
  return data as unknown[];
}

// The error's message, or null when they saved.
export async function saveMatches(
  rows: object[],
): Promise<string | null> {
  const { error } = await supabase
    .from("job_matches")
    .upsert(rows, { onConflict: "user_id,job_id" });
  return error ? error.message : null;
}

// The user's matches they haven't saved, applied to or dismissed.
export async function clearNewMatches(userId: string): Promise<void> {
  const { error } = await supabase
    .from("job_matches")
    .delete()
    .eq("user_id", userId)
    .is("status", null);
  if (error) throw new Error(`Could not clear old matches: ${error.message}`);
}
