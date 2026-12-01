import { supabase } from "../client.js";
import { count } from "./jobs.js";

const PAGE_SIZE = 1_000;
const UPSERT_BATCH_SIZE = 50;

export interface DeletedCompany {
  job_board: string;
  company_board_id: string;
}

export interface CompanyRow {
  id: string;
  name: string;
  job_board: string;
  company_board_id: string;
  nameOverride: string | null; // name_overrides.name
}

// Up to limit companies (all when null), by id.
export async function loadCompanies(limit: number | null): Promise<CompanyRow[]> {
  const companies: CompanyRow[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const pageSize = limit
      ? Math.min(PAGE_SIZE, limit - companies.length)
      : PAGE_SIZE;
    if (pageSize <= 0) break;

    const { data, error } = await supabase
      .from("companies")
      .select("id, name, job_board, company_board_id, name_overrides(name)")
      .order("id")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Could not load companies: ${error.message}`);

    for (const { name_overrides, ...row } of data as unknown as (Omit<CompanyRow, "nameOverride"> & {
      name_overrides: { name: string } | null;
    })[])
      companies.push({ ...row, nameOverride: name_overrides?.name ?? null });
    if (data.length < pageSize) break;
  }
  return companies;
}

// "job_board:company_board_id" of every saved company, so discovery doesn't verify them again.
export async function loadSavedBoards(): Promise<Set<string>> {
  const saved = new Set<string>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("companies")
      .select("job_board, company_board_id")
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load companies: ${error.message}`);
    for (const row of data)
      saved.add(
        `${row.job_board}:${String(row.company_board_id).toLowerCase()}`,
      );
    if (data.length < PAGE_SIZE) break;
  }
  return saved;
}

// Persist to the db in batches.
export async function upsertCompanies(companies: object[]) {
  let inserted = 0;
  let failedBatches = 0;
  let failedRows = 0;

  for (let start = 0; start < companies.length; start += UPSERT_BATCH_SIZE) {
    const batch = companies.slice(start, start + UPSERT_BATCH_SIZE);
    const batchLabel = `rows ${start + 1}-${start + batch.length}`;

    const { data, error } = await supabase
      .from("companies")
      .upsert(batch, {
        onConflict: "job_board,company_board_id",
        ignoreDuplicates: true,
      })
      .select("id");

    if (error) {
      failedBatches++;
      failedRows += batch.length;
      console.error(`Upsert ${batchLabel} failed: ${error.message}`);
      continue;
    }
    inserted += data.length;
  }

  return { inserted, failedBatches, failedRows };
}

// The error's message, or null when it saved.
export async function updateCompany(
  companyId: string,
  update: Record<string, unknown>,
): Promise<string | null> {
  const { error } = await supabase
    .from("companies")
    .update(update)
    .eq("id", companyId);
  return error ? error.message : null;
}

// Renames a company and the copy of its name on each of its jobs. The error's message, or null when it saved.
export async function renameCompany(companyId: string, name: string): Promise<string | null> {
  const company = await supabase.from("companies").update({ name }).eq("id", companyId);
  if (company.error) return company.error.message;
  const jobs = await supabase.from("jobs").update({ company_name: name }).eq("company_id", companyId);
  return jobs.error ? jobs.error.message : null;
}

// The company's fetch_failures, or null when it's gone; error is the message when it couldn't be read.
export async function loadFetchFailures(
  companyId: string,
): Promise<{ failures: number | null; error: string | null }> {
  const { data, error } = await supabase
    .from("companies")
    .select("fetch_failures")
    .eq("id", companyId)
    .maybeSingle();
  if (error) return { failures: null, error: error.message };
  return { failures: data ? (data.fetch_failures as number) : null, error: null };
}

export async function deleteCompaniesWithoutJobsSince(
  cutoff: string,
): Promise<DeletedCompany[]> {
  return deleted(supabase.from("companies").delete().lt("last_au_job_at", cutoff));
}

export async function deleteCompaniesFailingFetches(
  minFailures: number,
): Promise<DeletedCompany[]> {
  return deleted(
    supabase.from("companies").delete().gte("fetch_failures", minFailures),
  );
}

async function deleted(
  query: ReturnType<ReturnType<typeof supabase.from>["delete"]>,
): Promise<DeletedCompany[]> {
  const { data, error } = await query.select("job_board, company_board_id");
  if (error) throw new Error(`Could not delete companies: ${error.message}`);
  return data as DeletedCompany[];
}

export async function countCompaniesOnBoard(board: string): Promise<number> {
  return count(
    supabase
      .from("companies")
      .select("id", { count: "exact", head: true })
      .eq("job_board", board),
  );
}

export async function countFailedCompanies(): Promise<number> {
  return count(
    supabase
      .from("companies")
      .select("id", { count: "exact", head: true })
      .gt("fetch_failures", 0),
  );
}
