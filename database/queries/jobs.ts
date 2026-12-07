import { supabase } from "../client.js";
import { inList, inListBatches } from "./inList.js";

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

// The summaries of jobs without a summary embedding (of these summaries, or any), after the summary after in order, at
// most limit.
export async function loadUnembeddedJobSummaries(summaries: string[] | null, after: string | null, limit: number): Promise<string[]> {
  const { data, error } = await supabase.rpc("unembedded_job_summaries", { p_summaries: summaries, p_after: after, p_limit: limit });
  if (error) throw new Error(`Could not load unembedded job summaries: ${error.message}`);
  return (data as { summary: string }[]).map((row) => row.summary);
}

// Gives every job without a summary embedding whose summary is one of these its embedding. How many jobs got one.
export async function saveJobSummaryEmbeddings(rows: { summary: string; embedding: string }[]): Promise<number> {
  const { data, error } = await supabase.rpc("save_job_summary_embeddings", {
    p_summaries: rows.map((row) => row.summary),
    p_embeddings: rows.map((row) => row.embedding),
  });
  if (error) throw new Error(`Could not save job summary embeddings: ${error.message}`);
  return data as number;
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
