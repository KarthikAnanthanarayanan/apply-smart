import { supabase } from "../client.js";
import type { JobFilterArgs } from "./feed.js";
import { inList, inListBatches } from "./inList.js";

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

// Unscored jobs linked to the titles, up to maxRank.
export async function loadMatchCandidates(userId: string, titles: string[], limit: number): Promise<unknown[]> {
  const { data, error } = await supabase.rpc("match_candidates", {
    p_user_id: userId,
    p_titles: titles,
    p_limit: limit,
  });
  if (error) throw new Error(`Could not load match candidates: ${error.message}`);
  return data as unknown[];
}

// Unscored jobs from the standard titles nearest the titles' own, nearest first, up to limit.
export async function loadRelatedCandidates(userId: string, titles: string[], limit: number): Promise<unknown[]> {
  const { data, error } = await supabase.rpc("related_candidates", {
    p_user_id: userId,
    p_titles: titles,
    p_limit: limit,
  });
  if (error) throw new Error(`Could not load related candidates: ${error.message}`);
  return data as unknown[];
}

// The open jobs one of the user's titles finds that they have no match for, nearest first: every one at least cutoff
// similar, and at least its nearest least.
export async function loadTitleCandidates(userId: string, title: string, cutoff: number, least: number): Promise<unknown[]> {
  const { data, error } = await supabase.rpc("title_candidates", { p_user_id: userId, p_title: title, p_cutoff: cutoff, p_least: least });
  if (error) throw new Error(`Could not load title candidates: ${error.message}`);
  return data as unknown[];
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

export interface ScoredMatch {
  job_id: string;
  match_score: number;
  gemini_reasons: string[];
  gemini_checks: string[];
  scored_at: string;
  profile_hash: string | null;
  title: string;
  company_name: string;
  city: string | null;
  state: string | null;
  raw_data: unknown;
}

const PAGE_SIZE = 1_000;

// The user's matches at these companies, with what their jobs' scoring keys are worked out from.
export async function loadScoredMatches(userId: string, companyNames: string[]): Promise<ScoredMatch[]> {
  type Row = Omit<ScoredMatch, "title" | "company_name" | "city" | "state" | "raw_data"> & {
    jobs: { title: string; city: string | null; state: string | null; raw_data: unknown; companies: { name: string } };
  };
  const matches: ScoredMatch[] = [];
  for (const names of inListBatches([...new Set(companyNames)])) {
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from("job_matches")
        .select(
          "job_id, match_score, gemini_reasons, gemini_checks, scored_at, profile_hash, jobs!inner(title, city, state, raw_data, companies!inner(name))",
        )
        .eq("user_id", userId)
        .filter("jobs.companies.name", "in", inList(names))
        .order("job_id")
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(`Could not load scored matches: ${error.message}`);
      for (const { jobs, ...match } of data as unknown as Row[])
        matches.push({
          ...match,
          title: jobs.title,
          company_name: jobs.companies.name,
          city: jobs.city,
          state: jobs.state,
          raw_data: jobs.raw_data,
        });
      if (data.length < PAGE_SIZE) break;
    }
  }
  return matches;
}

// The error's message, or null when they saved.
export async function saveMatches(rows: object[]): Promise<string | null> {
  const { error } = await supabase.from("job_matches").upsert(rows, { onConflict: "user_id,job_id" });
  return error ? error.message : null;
}

// Deletes the user's matches for jobs only the removed roles link to, keeping applied ones. How many went.
export async function removeRoleMatches(userId: string, removed: string[], remaining: string[]): Promise<number> {
  const { data, error } = await supabase.rpc("remove_role_matches", { p_user_id: userId, p_removed: removed, p_remaining: remaining });
  if (error) throw new Error(`Could not remove the removed roles' matches: ${error.message}`);
  return data as number;
}

// The user's matches scored with details they've since changed, not applied to, highest previous score first: up to
// limit, or all of them.
export async function loadStaleMatches(userId: string, limit: number | null = null): Promise<unknown[]> {
  const { data, error } = await supabase.rpc("stale_matches", { p_user_id: userId, p_limit: limit });
  if (error) throw new Error(`Could not load stale matches: ${error.message}`);
  return data as unknown[];
}

// Counts a run re-scoring the user's stale matches on the day, unless they've had max. Whether it was counted.
export async function claimRescoreRun(userId: string, day: string, max: number): Promise<boolean> {
  const { data, error } = await supabase.rpc("claim_rescore_run", { p_user_id: userId, p_day: day, p_max: max });
  if (error) throw new Error(`Could not count the re-scoring run: ${error.message}`);
  return data === true;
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
