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
  more_places: number;
  apply_url: string | null;
  last_updated: string;
  match_score: number;
  matched_title: string | null;
  scored_at: string;
  applied_at: string | null;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string | null;
  is_fresh: boolean;
  pay: unknown; // raw_data.facts.pay
  logo: string | null; // the logo's path in the logos bucket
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
