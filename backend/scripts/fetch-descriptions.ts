import { setTimeout as sleep } from "node:timers/promises";
import { supabase } from "../src/queries/client.js";
import { DESCRIPTION_BOARDS, fetchDescription, type DescriptionBoard } from "../src/services/ats/index.js";
import { PAGE_INTERVAL_MS } from "../src/services/ats/http.js";

// Fetches and stores raw_data.description for the Workday and BambooHR jobs that don't have one yet: their listings
// have no descriptions. Each host gets one request at a time, PAGE_INTERVAL_MS apart, with HOSTS_AT_ONCE hosts in parallel.
const HOSTS_AT_ONCE = 8;
const PAGE_SIZE = 1_000;

interface Job {
  id: string;
  board_job_id: string;
  apply_url: string | null;
  raw_data: Record<string, unknown> | null;
  companies: { job_board: DescriptionBoard; company_board_id: string };
}

async function loadJobsWithoutDescriptions(): Promise<Job[]> {
  const jobs: Job[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("jobs")
      .select("id, board_job_id, apply_url, raw_data, companies!inner(job_board, company_board_id)")
      .in("companies.job_board", [...DESCRIPTION_BOARDS])
      .is("raw_data->>description", null)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load jobs: ${error.message}`);
    jobs.push(...(data as unknown as Job[]));
    if (data.length < PAGE_SIZE) break;
  }
  return jobs;
}

function hostOf(job: Job): string {
  try {
    return new URL(job.apply_url ?? "").host;
  } catch {
    return job.companies.company_board_id;
  }
}

async function fetchAndSave(job: Job): Promise<string | null> {
  const { job_board, company_board_id } = job.companies;
  const res = await fetchDescription(job_board, company_board_id, job.board_job_id);
  if (!res.ok) return res.reason;
  if (!res.description) return "detail has no description";
  const { error } = await supabase
    .from("jobs")
    .update({ raw_data: { ...job.raw_data, description: res.description } })
    .eq("id", job.id);
  return error ? `saving failed: ${error.message}` : null;
}

async function countWithDescriptions(board: DescriptionBoard): Promise<{ withDescription: number; total: number }> {
  const query = () =>
    supabase.from("jobs").select("id, companies!inner(job_board)", { count: "exact", head: true }).eq("companies.job_board", board);
  const [all, described] = await Promise.all([query(), query().not("raw_data->>description", "is", null)]);
  if (all.error || described.error) throw new Error(`Could not count ${board} jobs: ${(all.error ?? described.error)!.message}`);
  return { withDescription: described.count ?? 0, total: all.count ?? 0 };
}

async function main(): Promise<void> {
  const jobs = await loadJobsWithoutDescriptions();
  const byHost = new Map<string, Job[]>();
  for (const job of jobs) byHost.set(hostOf(job), [...(byHost.get(hostOf(job)) ?? []), job]);
  console.log(`${jobs.length} jobs without descriptions on ${byHost.size} hosts`);

  const failed = new Map<DescriptionBoard, number>(DESCRIPTION_BOARDS.map((board) => [board, 0]));
  const hosts = [...byHost.values()];
  const worker = async () => {
    for (let hostJobs = hosts.shift(); hostJobs; hostJobs = hosts.shift()) {
      for (const [i, job] of hostJobs.entries()) {
        if (i > 0) await sleep(PAGE_INTERVAL_MS);
        const failure = await fetchAndSave(job);
        if (!failure) continue;
        failed.set(job.companies.job_board, failed.get(job.companies.job_board)! + 1);
        console.error(`${job.companies.job_board}/${job.companies.company_board_id} ${job.board_job_id}: ${failure}`);
      }
    }
  };
  await Promise.all(Array.from({ length: HOSTS_AT_ONCE }, worker));

  for (const board of DESCRIPTION_BOARDS) {
    const { withDescription, total } = await countWithDescriptions(board);
    console.log(`${board}: ${withDescription}/${total} jobs have a description, ${failed.get(board)} failed this run`);
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
