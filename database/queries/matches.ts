import { supabase } from "../client.js";
import type { JobFilterArgs } from "./feed.js";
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

// open: every match not applied to; yours: those scoring 60 or more; more: the rest; applied: the user's Clicked list.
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

// Every job at least cutoff similar to one of the user's titles, and at least its least nearest, nearest first, each
// saying whether the user has a match for it.
export async function loadTitleCandidates(
  userId: string,
  title: string,
  cutoff: number,
  least: number,
): Promise<{ id: string; similarity: number; graded: boolean }[]> {
  return allPages<{ id: string; similarity: number; graded: boolean }>("title candidates", (from, to) =>
    supabase.rpc("title_candidates", { p_user_id: userId, p_title: title, p_cutoff: cutoff, p_least: least }).range(from, to),
  );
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

// The jobs of the user's matches graded with a profile other than the one hashed to hash, applied ones included.
export async function loadStaleMatches(userId: string, hash: string): Promise<string[]> {
  return allPages<string>("stale matches", (from, to) =>
    supabase.rpc("stale_matches", { p_user_id: userId, p_hash: hash }).range(from, to),
  );
}

// What grading each of these jobs for the user needs, as match_fits works it out: a job without a title embedding is
// left out.
export interface MatchFit {
  job_id: string;
  title_fit: number; // cosine similarity of the job's title to the nearest of the user's titles
  matched_title: string; // that title, normalised
  profile_fit: number | null; // of the job's content to the user's profile, null while either has no embedding
  facts: unknown;
}

export async function loadMatchFits(userId: string, jobIds: string[]): Promise<MatchFit[]> {
  const { data, error } = await supabase.rpc("match_fits", { p_user_id: userId, p_job_ids: jobIds });
  if (error) throw new Error(`Could not load match fits: ${error.message}`);
  return data as MatchFit[];
}

export async function countMatches(userId: string): Promise<number> {
  const { count, error } = await supabase.from("job_matches").select("job_id", { count: "exact", head: true }).eq("user_id", userId);
  if (error) throw new Error(`Could not count matches: ${error.message}`);
  return count ?? 0;
}

// How many of the user's matches each list holds: Yours (60 or more), More roles (the rest) and Clicked (applied).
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
