import { supabase } from "../client.js";
import { inList, inListBatches } from "./inList.js";

// Each null when its filter is off: the search words as ilike patterns, states as full names, work modes and employment
// types as stored.
export interface JobFilterArgs {
  p_words: string[] | null;
  p_states: string[] | null;
  p_modes: string[] | null;
  p_types: string[] | null;
}

export interface FeedRow {
  job_id: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  more_places: number;
  apply_url: string | null;
  last_updated: string;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string | null;
  is_fresh: boolean;
  pay: unknown; // raw_data.facts.pay
  logo: string | null; // the logo's path in the logos bucket
}

// after: the last row of the page before, as [posted_at, last_updated, job_id]. excludeUser: leave out the jobs graded
// for this user.
export async function loadFeedRows(
  filters: JobFilterArgs,
  limit: number,
  after: [string | null, string, string] | null,
  excludeUser: string | null = null,
): Promise<FeedRow[]> {
  const { data, error } = await supabase.rpc("feed_jobs", {
    p_limit: limit,
    p_after_posted: after?.[0] ?? null,
    p_after_updated: after?.[1] ?? null,
    p_after_id: after?.[2] ?? null,
    p_exclude_user: excludeUser,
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

// The work modes and employment types some job has.
export async function loadJobKinds(): Promise<{ workModes: string[]; employmentTypes: string[] }> {
  const { data, error } = await supabase.rpc("job_kinds").single();
  if (error) throw new Error(`Could not load job kinds: ${error.message}`);
  const kinds = data as { work_modes: string[]; employment_types: string[] };
  return { workModes: kinds.work_modes, employmentTypes: kinds.employment_types };
}

export async function countRows(table: "jobs"): Promise<number> {
  const { count, error } = await supabase.from(table).select("id", { count: "exact", head: true });
  if (error) throw new Error(`Could not count ${table}: ${error.message}`);
  return count ?? 0;
}

// Boards whose last fetch worked.
export async function countActiveBoards(): Promise<number> {
  const { count, error } = await supabase
    .from("companies")
    .select("id", { count: "exact", head: true })
    .eq("fetch_failures", 0)
    .neq("job_board", "prosple"); // a job site isn't an employer
  if (error) throw new Error(`Could not count active boards: ${error.message}`);
  return count ?? 0;
}

// Which of these jobs are Prosple's (their company is the Prosple board): their Apply link opens the role's listing on a
// job site, not the employer's own page.
export async function loadListedJobIds(jobIds: string[]): Promise<Set<string>> {
  const listed = new Set<string>();
  for (const batch of inListBatches(jobIds)) {
    const { data, error } = await supabase
      .from("jobs")
      .select("id, companies!inner(job_board)")
      .filter("id", "in", inList(batch))
      .eq("companies.job_board", "prosple");
    if (error) throw new Error(`Could not load listed jobs: ${error.message}`);
    for (const row of data as { id: string }[]) listed.add(row.id);
  }
  return listed;
}
