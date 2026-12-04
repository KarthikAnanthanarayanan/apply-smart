import { supabase } from "../client.js";
import { inList, inListBatches } from "./inList.js";
import { normaliseTitle } from "./titles.js";

const PAGE_SIZE = 1_000;

export type StoredJobs = Map<
  string,
  {
    duplicateKey: string;
    lastUpdated: string;
    postedAt: string | null;
    description?: string | null;
    contentHash: string | null;
  }
>;

export async function loadStoredJobs(companyId: string, withDescriptions = false): Promise<StoredJobs> {
  const jobs: StoredJobs = new Map();
  const columns = `board_job_id, duplicate_key, last_updated, posted_at, content_hash${withDescriptions ? ", description:raw_data->>description" : ""}`;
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
        postedAt: row.posted_at ?? null,
        description: row.description,
        contentHash: row.content_hash,
      });
    if (data.length < PAGE_SIZE) break;
  }
  return jobs;
}

// The error's message, or null when it saved.
export async function rekeyJob(companyId: string, boardJobId: string, duplicateKey: string): Promise<string | null> {
  const { error } = await supabase
    .from("jobs")
    .update({ duplicate_key: duplicateKey })
    .eq("company_id", companyId)
    .eq("board_job_id", boardJobId);
  return error ? error.message : null;
}

// The error's message, or null when they saved.
export async function upsertJobRows(rows: object[]): Promise<string | null> {
  const { error } = await supabase.from("jobs").upsert(rows, { onConflict: "duplicate_key" }); // When a job is reposted etc. just update it instead of adding a new entry/erroring.
  return error ? error.message : null;
}

export async function deleteCompanyJobs(companyId: string): Promise<void> {
  const { error } = await supabase.from("jobs").delete().eq("company_id", companyId);
  if (error) throw new Error(`Could not delete jobs: ${error.message}`);
}

export async function deleteCompanyJobsById(companyId: string, boardJobIds: string[]): Promise<void> {
  for (const batch of inListBatches(boardJobIds)) {
    const { error } = await supabase.from("jobs").delete().eq("company_id", companyId).filter("board_job_id", "in", inList(batch));
    if (error) throw new Error(`Could not delete closed jobs: ${error.message}`);
  }
}

export async function loadExistingJobIds(ids: string[]): Promise<Set<string>> {
  const { data, error } = await supabase.from("jobs").select("id").in("id", ids);
  if (error) throw new Error(`Could not look up jobs: ${error.message}`);
  return new Set(data.map((row) => row.id as string));
}

// Where a company named companyName already lists each title on boards other than excludedBoards, as
// "normalised title|city|state": its own postings, which a job board listing its jobs again shouldn't repeat.
export async function loadOwnPostingKeys(companyName: string, excludedBoards: readonly string[]): Promise<Set<string>> {
  const pattern = companyName.trim().replace(/[\\%_]/g, (c) => `\\${c}`);
  const { data, error } = await supabase
    .from("jobs")
    .select("title, city, state, companies!inner(job_board)")
    .ilike("company_name", pattern)
    .not("companies.job_board", "in", inList(excludedBoards))
    .limit(10_000);
  if (error) throw new Error(`Could not load the company's own postings: ${error.message}`);
  return new Set(
    (data as { title: string; city: string | null; state: string | null }[]).map((row) =>
      postingKey(normaliseTitle(row.title), row.city, row.state),
    ),
  );
}

export function postingKey(normalisedTitle: string, city: string | null, state: string | null): string {
  return `${normalisedTitle}|${(city ?? "").toLowerCase()}|${(state ?? "").toLowerCase()}`;
}

export interface EmployerPostings {
  applyUrls: { id: string; apply_url: string }[];
  postings: { id: string; company_name: string; title: string; city: string | null; state: string | null }[];
}

// For a list's roles: the jobs on other boards whose apply links end with one of these tails, and the postings of the
// companies with these names (any case), leaving out the excluded board's own jobs.
export async function loadEmployerPostings(tails: string[], companyNames: string[], excludedBoard: string): Promise<EmployerPostings> {
  // A PostgREST value in double quotes, its LIKE wildcards matched literally.
  const pattern = (text: string, prefix = "") => `"${(prefix + text.replace(/[\\%_]/g, (c) => `\\${c}`)).replace(/[\\"]/g, "\\$&")}"`;
  const applyUrls: EmployerPostings["applyUrls"] = [];
  for (const batch of inListBatches(tails, 30, 2_000)) {
    const { data, error } = await supabase
      .from("jobs")
      .select("id, apply_url, companies!inner(job_board)")
      .neq("companies.job_board", excludedBoard)
      .or(batch.map((tail) => `apply_url.ilike.${pattern(tail, "*")}`).join(","))
      .limit(10_000);
    if (error) throw new Error(`Could not load employers' apply links: ${error.message}`);
    for (const row of data as { id: string; apply_url: string | null }[])
      if (row.apply_url) applyUrls.push({ id: row.id, apply_url: row.apply_url });
  }
  const postings: EmployerPostings["postings"] = [];
  for (const batch of inListBatches(companyNames, 50, 2_000)) {
    const { data, error } = await supabase
      .from("jobs")
      .select("id, company_name, title, city, state, companies!inner(job_board)")
      .neq("companies.job_board", excludedBoard)
      .filter("company_name", "ilike(any)", `{${batch.map((name) => pattern(name.trim())).join(",")}}`)
      .limit(10_000);
    if (error) throw new Error(`Could not load employers' postings: ${error.message}`);
    for (const row of data as { id: string; company_name: string | null; title: string; city: string | null; state: string | null }[]) {
      if (row.company_name)
        postings.push({ id: row.id, company_name: row.company_name, title: row.title, city: row.city, state: row.state });
    }
  }
  return { applyUrls, postings };
}

// One job for each content key without a content embedding (of these keys, or any), after the key after in key
// order, at most limit: what its content text is rebuilt from.
export async function loadUnembeddedJobContents(
  keys: string[] | null,
  after: string | null,
  limit: number,
): Promise<{ content_key: string; title: string; raw_data: unknown }[]> {
  const { data, error } = await supabase.rpc("unembedded_job_contents", { p_keys: keys, p_after: after, p_limit: limit });
  if (error) throw new Error(`Could not load unembedded job contents: ${error.message}`);
  return data as { content_key: string; title: string; raw_data: unknown }[];
}

// Gives every job without a content embedding whose content key is one of these its embedding. How many jobs got one.
export async function saveJobContentEmbeddings(rows: { key: string; embedding: string }[]): Promise<number> {
  const { data, error } = await supabase.rpc("save_job_content_embeddings", {
    p_keys: rows.map((row) => row.key),
    p_embeddings: rows.map((row) => row.embedding),
  });
  if (error) throw new Error(`Could not save job content embeddings: ${error.message}`);
  return data as number;
}
