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
}

export async function loadMatchRows({
  userId,
  limit,
  after,
  filters,
}: {
  userId: string;
  limit: number;
  after: [number, string, string] | null;
  filters?: JobFilterArgs;
}): Promise<MatchRow[]> {
  const { data, error } = await supabase.rpc("list_matches", {
    p_user_id: userId,
    p_limit: limit,
    p_after_score: after?.[0] ?? null,
    p_after_scored_at: after?.[1] ?? null,
    p_after_job_id: after?.[2] ?? null,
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

export interface ScoredMatch {
  job_id: string;
  match_score: number;
  gemini_reasons: string[];
  gemini_checks: string[];
  scored_at: string;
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
          "job_id, match_score, gemini_reasons, gemini_checks, scored_at, jobs!inner(title, city, state, raw_data, companies!inner(name))",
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

// The user's matches.
export async function clearMatches(userId: string): Promise<void> {
  const { error } = await supabase.from("job_matches").delete().eq("user_id", userId);
  if (error) throw new Error(`Could not clear old matches: ${error.message}`);
}

export async function countMatches(userId: string): Promise<number> {
  const { count, error } = await supabase.from("job_matches").select("job_id", { count: "exact", head: true }).eq("user_id", userId);
  if (error) throw new Error(`Could not count matches: ${error.message}`);
  return count ?? 0;
}
