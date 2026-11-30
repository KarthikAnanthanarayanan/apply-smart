import { supabase } from "../client.js";

const PAGE_SIZE = 1_000;
const ID_BATCH_SIZE = 100; // ids per request, keeping its URL short

export interface UnlinkedJob {
  id: string;
  title: string;
}

export type StoredJobs = Map<
  string,
  {
    duplicateKey: string;
    lastUpdated: string;
    description?: string | null;
    contentHash: string | null;
  }
>;

// Gets all the jobs (or one company's jobs) that aren't linked to a standard title yet.
export async function loadUnlinkedJobs(companyId?: string): Promise<UnlinkedJob[]> {
  const jobs: UnlinkedJob[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase
      .from("jobs")
      .select("id, title, job_standard_titles(job_id)")
      .is("job_standard_titles", null);
    if (companyId) query = query.eq("company_id", companyId);
    const { data, error } = await query
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error)
      throw new Error(`Could not load unlinked jobs: ${error.message}`);

    jobs.push(
      ...data.map((row) => ({
        id: row.id as string,
        title: row.title as string,
      })),
    );
    if (data.length < PAGE_SIZE) break;
  }
  return jobs;
}

export async function loadStoredJobs(
  companyId: string,
  withDescriptions = false,
): Promise<StoredJobs> {
  const jobs: StoredJobs = new Map();
  const columns = `board_job_id, duplicate_key, last_updated, content_hash${withDescriptions ? ", description:raw_data->>description" : ""}`;
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("jobs")
      .select(columns)
      .eq("company_id", companyId)
      .order("board_job_id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load stored jobs: ${error.message}`);

    for (const row of data as unknown as Record<string, string | null>[])
      jobs.set(row.board_job_id!, {
        duplicateKey: row.duplicate_key!,
        lastUpdated: row.last_updated!,
        description: row.description,
        contentHash: row.content_hash,
      });
    if (data.length < PAGE_SIZE) break;
  }
  return jobs;
}

// The error's message, or null when it saved.
export async function rekeyJob(
  companyId: string,
  boardJobId: string,
  duplicateKey: string,
): Promise<string | null> {
  const { error } = await supabase
    .from("jobs")
    .update({ duplicate_key: duplicateKey })
    .eq("company_id", companyId)
    .eq("board_job_id", boardJobId);
  return error ? error.message : null;
}

// The error's message, or null when they saved.
export async function upsertJobRows(
  rows: object[],
): Promise<string | null> {
  const { error } = await supabase
    .from("jobs")
    .upsert(rows, { onConflict: "duplicate_key" }); // When a job is reposted etc. just update it instead of adding a new entry/erroring.
  return error ? error.message : null;
}

export async function deleteCompanyJobs(companyId: string): Promise<void> {
  const { error } = await supabase
    .from("jobs")
    .delete()
    .eq("company_id", companyId);
  if (error) throw new Error(error.message);
}

export async function deleteCompanyJobsById(
  companyId: string,
  boardJobIds: string[],
): Promise<void> {
  const { error } = await supabase
    .from("jobs")
    .delete()
    .eq("company_id", companyId)
    .in("board_job_id", boardJobIds);
  if (error) throw new Error(error.message);
}

// Jobs last updated before cutoff at companies whose last fetch failed. Every other company's jobs were checked against
// its board tonight, which keeps the jobs it still lists even when it gives them no date.
export async function deleteJobsOfFailingCompaniesUpdatedBefore(cutoff: string): Promise<number> {
  const companyIds: string[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("companies")
      .select("id")
      .gt("fetch_failures", 0)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load failing companies: ${error.message}`);
    companyIds.push(...data.map((row) => row.id as string));
    if (data.length < PAGE_SIZE) break;
  }
  let deleted = 0;
  for (let start = 0; start < companyIds.length; start += ID_BATCH_SIZE) {
    const { count, error } = await supabase
      .from("jobs")
      .delete({ count: "exact" })
      .in("company_id", companyIds.slice(start, start + ID_BATCH_SIZE))
      .lt("last_updated", cutoff);
    if (error) throw new Error(`Could not delete expired jobs: ${error.message}`);
    deleted += count ?? 0;
  }
  return deleted;
}

export async function countJobsOnBoard(board: string): Promise<number> {
  return count(
    supabase
      .from("jobs")
      .select("id, companies!inner(job_board)", {
        count: "exact",
        head: true,
      })
      .eq("companies.job_board", board),
  );
}

export async function countJobs(): Promise<number> {
  return count(
    supabase.from("jobs").select("id", { count: "exact", head: true }),
  );
}

export async function countLinkedJobs(): Promise<number> {
  return count(
    supabase.from("jobs").select("id, job_standard_titles!inner(job_id)", {
      count: "exact",
      head: true,
    }),
  );
}

export async function countJobsCreatedSince(since: string): Promise<number> {
  return count(
    supabase
      .from("jobs")
      .select("id", { count: "exact", head: true })
      .gte("created_at", since),
  );
}

export async function count(
  query: PromiseLike<{
    count: number | null;
    error: { message: string } | null;
  }>,
): Promise<number> {
  const { count: n, error } = await query;
  if (error) throw new Error(`Health report count failed: ${error.message}`);
  return n ?? 0;
}
