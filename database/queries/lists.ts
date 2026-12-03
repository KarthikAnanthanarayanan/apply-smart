import { supabase } from "../client.js";
import { inList, inListBatches } from "./inList.js";
import { allPages } from "./pages.js";

// For GitHub job lists (job_board github_list): the companies and jobs a list's roles are matched against, and the
// ads the list holds as its own jobs.

export interface KnownCompany {
  id: string;
  name: string;
  job_board: string;
  company_board_id: string;
}

export interface KnownJob {
  id: string;
  company_id: string;
  board_job_id: string;
  title: string;
  city: string | null;
  state: string | null;
  apply_url: string | null;
}

export async function loadKnownCompanies(): Promise<KnownCompany[]> {
  return allPages<KnownCompany>("companies", (from, to) =>
    supabase.from("companies").select("id, name, job_board, company_board_id").order("id").range(from, to),
  );
}

// The jobs of these companies, without their stored ads: only what matching reads.
export async function loadCompanyJobs(companyIds: string[]): Promise<KnownJob[]> {
  const jobs: KnownJob[] = [];
  for (const batch of inListBatches(companyIds)) {
    const rows = await allPages<KnownJob>("jobs", (from, to) =>
      supabase
        .from("jobs")
        .select("id, company_id, board_job_id, title, city, state, apply_url")
        .filter("company_id", "in", inList(batch))
        .order("id")
        .range(from, to),
    );
    jobs.push(...rows);
  }
  return jobs;
}

// Adds a company the list found a board for, or returns the one already saved for that board.
export async function addCompany(company: { name: string; job_board: string; company_board_id: string }): Promise<KnownCompany> {
  const inserted = await supabase
    .from("companies")
    .upsert(company, { onConflict: "job_board,company_board_id", ignoreDuplicates: true })
    .select("id, name, job_board, company_board_id");
  if (inserted.error) throw new Error(`Could not add company: ${inserted.error.message}`);
  if (inserted.data.length > 0) return inserted.data[0] as KnownCompany;
  const existing = await supabase
    .from("companies")
    .select("id, name, job_board, company_board_id")
    .eq("job_board", company.job_board)
    .eq("company_board_id", company.company_board_id)
    .single();
  if (existing.error) throw new Error(`Could not load company: ${existing.error.message}`);
  return existing.data as KnownCompany;
}

// The ads the list holds as its own jobs (found on employers' sites), by role key, with what was read from each.
export async function loadListAds(listId: string): Promise<Map<string, Record<string, unknown>>> {
  const rows = await allPages<{ board_job_id: string; raw_data: Record<string, unknown> | null }>("jobs", (from, to) =>
    supabase.from("jobs").select("board_job_id, raw_data").eq("company_id", listId).order("id").range(from, to),
  );
  return new Map(rows.map((row) => [row.board_job_id, row.raw_data ?? {}]));
}

// The list's own jobs: board_job_id -> job id.
export async function loadListJobIds(listId: string): Promise<Map<string, string>> {
  const rows = await allPages<{ id: string; board_job_id: string }>("jobs", (from, to) =>
    supabase.from("jobs").select("id, board_job_id").eq("company_id", listId).order("id").range(from, to),
  );
  return new Map(rows.map((row) => [row.board_job_id, row.id]));
}

// Which of these job ids are still saved.
export async function loadExistingJobIds(jobIds: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const batch of inListBatches(jobIds)) {
    const { data, error } = await supabase.from("jobs").select("id").filter("id", "in", inList(batch));
    if (error) throw new Error(`Could not check jobs: ${error.message}`);
    for (const row of data as { id: string }[]) found.add(row.id);
  }
  return found;
}

// The list's companies row, or null when it has none.
export async function loadListCompany(repo: string): Promise<KnownCompany | null> {
  const { data, error } = await supabase
    .from("companies")
    .select("id, name, job_board, company_board_id")
    .eq("job_board", "github_list")
    .eq("company_board_id", repo)
    .maybeSingle();
  if (error) throw new Error(`Could not load the list's row: ${error.message}`);
  return data as KnownCompany | null;
}
