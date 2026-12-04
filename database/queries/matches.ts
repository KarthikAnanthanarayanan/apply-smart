import { supabase } from "../client.js";
import type { JobFilterArgs } from "./feed.js";
import { inList, inListBatches } from "./inList.js";
import { allPages } from "./pages.js";

export interface MatchRow {
  job_id: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  apply_url: string | null;
  last_updated: string;
  match_score: number;
  facts: unknown; // what the job's ad requires, read as it was saved (jobFacts)
  scored_at: string;
  applied_at: string | null;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string | null;
  is_fresh: boolean;
}

// open and yours: every match not applied to, whatever its score; applied: the user's Clicked list. ("more" lists no
// matches: More roles is the feed's other jobs.)
export type MatchView = "open" | "yours" | "more" | "applied";

// Where a page starts: after this open match (best score first) or applied one (most recently applied first).
export type MatchCursor = { score: number; scoredAt: string; jobId: string } | { appliedAt: string; jobId: string };

export async function loadMatchRows({
  userId,
  view,
  limit,
  after,
  filters,
}: {
  userId: string;
  view: MatchView;
  limit: number;
  after: MatchCursor | null;
  filters?: JobFilterArgs;
}): Promise<MatchRow[]> {
  const { data, error } = await supabase.rpc("list_matches", {
    p_user_id: userId,
    p_limit: limit,
    p_view: view,
    p_after_score: after && "score" in after ? after.score : null,
    p_after_scored_at: after && "scoredAt" in after ? after.scoredAt : null,
    p_after_applied_at: after && "appliedAt" in after ? after.appliedAt : null,
    p_after_job_id: after?.jobId ?? null,
    ...filters,
  });
  if (error) throw new Error(`Could not load matches: ${error.message}`);
  return data as MatchRow[];
}

// Deletes the user's matches a removed title found, keeping applied ones and moving any a remaining title reaches at
// least cutoff similar to that title, in one statement. How many went.
export async function removeTitleMatches(userId: string, removed: string[], remaining: string[], cutoff: number): Promise<number> {
  const { data, error } = await supabase.rpc("remove_title_matches", {
    p_user_id: userId,
    p_removed: removed,
    p_remaining: remaining,
    p_cutoff: cutoff,
  });
  if (error) throw new Error(`Could not remove the removed titles' matches: ${error.message}`);
  return data as number;
}

// The error's message, or null when they saved.
export async function saveMatches(rows: object[]): Promise<string | null> {
  const { error } = await supabase.from("job_matches").upsert(rows, { onConflict: "user_id,job_id" });
  return error ? error.message : null;
}

// Each of the user's matches as their last scoring run saved it, applied ones included.
export interface SavedMatch {
  job_id: string;
  match_score: number;
  matched_title: string | null;
  profile_hash: string | null;
  applied_at: string | null;
}

export async function loadUserMatches(userId: string): Promise<SavedMatch[]> {
  return allPages<SavedMatch>("matches", (from, to) =>
    supabase
      .from("job_matches")
      .select("job_id, match_score, matched_title, profile_hash, applied_at")
      .eq("user_id", userId)
      .order("job_id")
      .range(from, to),
  );
}

// Deletes the user's matches for these jobs, leaving any they applied to.
export async function deleteUnappliedMatches(userId: string, jobIds: string[]): Promise<void> {
  for (const batch of inListBatches(jobIds)) {
    const { error } = await supabase
      .from("job_matches")
      .delete()
      .eq("user_id", userId)
      .is("applied_at", null)
      .filter("job_id", "in", inList(batch));
    if (error) throw new Error(`Could not delete matches: ${error.message}`);
  }
}

export async function countMatches(userId: string): Promise<number> {
  const { count, error } = await supabase.from("job_matches").select("job_id", { count: "exact", head: true }).eq("user_id", userId);
  if (error) throw new Error(`Could not count matches: ${error.message}`);
  return count ?? 0;
}

// How many jobs each list holds: Yours (every match not applied to), More roles (the feed's jobs not graded for the
// user) and Clicked (applied).
export async function countMatchViews(userId: string): Promise<{ yours: number; more: number; applied: number }> {
  const { data, error } = await supabase.rpc("match_view_counts", { p_user_id: userId }).single();
  if (error) throw new Error(`Could not count matches: ${error.message}`);
  const counts = data as { yours: number | string; more: number | string; applied: number | string };
  return { yours: Number(counts.yours), more: Number(counts.more), applied: Number(counts.applied) };
}

// Marks the user's own match applied at a time, or not applied with null. Its applied_at as saved, or undefined when
// the user has no match for the job.
export async function setApplied(userId: string, jobId: string, at: string | null): Promise<string | null | undefined> {
  const { data, error } = await supabase
    .from("job_matches")
    .update({ applied_at: at })
    .eq("user_id", userId)
    .eq("job_id", jobId)
    .select("applied_at")
    .maybeSingle();
  if (error) throw new Error(`Could not update the match: ${error.message}`);
  return data ? (data.applied_at as string | null) : undefined;
}
