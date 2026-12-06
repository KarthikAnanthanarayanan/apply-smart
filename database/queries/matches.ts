import { supabase } from "../client.js";
import type { JobFilterArgs } from "./feed.js";

const FOREIGN_KEY_VIOLATION = "23503";

export interface MatchRow {
  job_id: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  more_places: number;
  apply_url: string | null;
  last_updated: string;
  match_score: number | null; // null for a More roles job applied to before it was scored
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

// The user's matches of these jobs, as list_matches gives each, best first.
export async function loadMatchCards(userId: string, jobIds: string[]): Promise<MatchRow[]> {
  if (jobIds.length === 0) return [];
  const { data, error } = await supabase.rpc("match_cards", { p_user_id: userId, p_job_ids: jobIds });
  if (error) throw new Error(`Could not load matches: ${error.message}`);
  return data as MatchRow[];
}

export async function countMatches(userId: string): Promise<number> {
  const { count, error } = await supabase
    .from("job_matches")
    .select("job_id", { count: "exact", head: true })
    .eq("user_id", userId)
    .or("match_score.not.is.null,applied_at.not.is.null");
  if (error) throw new Error(`Could not count matches: ${error.message}`);
  return count ?? 0;
}

// How many jobs each list holds: Yours (every match not applied to), More roles (the feed's jobs not graded for the
// user) and Clicked (applied), with the filters on, if any.
export async function countMatchViews(
  userId: string,
  filters?: Omit<JobFilterArgs, "p_words">,
): Promise<{ yours: number; more: number; applied: number }> {
  const { data, error } = await supabase.rpc("match_view_counts", { p_user_id: userId, ...filters }).single();
  if (error) throw new Error(`Could not count matches: ${error.message}`);
  const counts = data as { yours: number | string; more: number | string; applied: number | string };
  return { yours: Number(counts.yours), more: Number(counts.more), applied: Number(counts.applied) };
}

// Marks the user's job applied at a time, or not applied with null. Its applied_at as saved, or undefined when the job
// doesn't exist (or the user has no profile). A job the user has no match for (one from More roles) gets a match with no
// score, which the next scoring run scores; moving it back deletes that match (unless it holds feedback, which keeps
// it without a score), so the job returns to More roles.
export async function setApplied(userId: string, jobId: string, at: string | null): Promise<string | null | undefined> {
  if (at === null) {
    const { data: removed, error } = await supabase
      .from("job_matches")
      .delete()
      .eq("user_id", userId)
      .eq("job_id", jobId)
      .is("match_score", null)
      .is("feedback_at", null)
      .select("job_id");
    if (error) throw new Error(`Could not update the match: ${error.message}`);
    if (removed.length > 0) return null;
  }
  const { data, error } = await supabase
    .from("job_matches")
    .update({ applied_at: at })
    .eq("user_id", userId)
    .eq("job_id", jobId)
    .select("applied_at")
    .maybeSingle();
  if (error) throw new Error(`Could not update the match: ${error.message}`);
  if (data || at === null) return data ? (data.applied_at as string | null) : undefined;

  const { data: added, error: addError } = await supabase
    .from("job_matches")
    .insert({ user_id: userId, job_id: jobId, applied_at: at })
    .select("applied_at")
    .single();
  if (addError?.code === FOREIGN_KEY_VIOLATION) return undefined; // no such job, or no profile
  if (addError) throw new Error(`Could not save the job to Applied: ${addError.message}`);
  return added.applied_at as string;
}
