import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { supabase } from "../../../../database/queries/client.js";
import {
  fetchDescription,
  fetchJobs,
  hasSeparateDescriptions,
  type AtsJob,
  type DescriptionBoard,
  type JobBoard,
} from "../../services/ats/index.js";
import { PAGE_INTERVAL_MS } from "../../services/ats/shared/http.js";
import { linkKnownTitles } from "../titles/standardiseTitles.js";
import { errorMessage } from "../../errors.js";
import { DAY_MS, daysBefore } from "../../time.js";

const PAGE_SIZE = 1_000; // how many companies are read from db at once.
const REQUEST_INTERVAL_MS = 1_000; // 1s gap b/w requests so we don't get rate-limited.
const SAVE_BATCH_SIZE = 50; // how many jobs are saved at one time in the table.
const DELETE_BATCH_SIZE = 100; // how many stale jobs are deleted at one time.
export const MAX_JOB_AGE_DAYS = 20; // jobs not updated on the board within this many days are deleted.

export interface Company {
  id: string;
  name: string;
  job_board: JobBoard;
  company_board_id: string;
}

interface JobRow {
  company_id: string;
  company_name?: string; // copied from companies so jobs.search can include it
  board_job_id: string;
  duplicate_key: string;
  title: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  apply_url: string | null;
  raw_data: Record<string, unknown>;
  last_updated: string;
  content_hash?: string; // set by rowsToSave
}

type StoredJobs = Map<
  string,
  {
    duplicateKey: string;
    lastUpdated: string;
    description?: string | null;
    contentHash: string | null;
  }
>;

// When each board's next company may start. All sync workers run in one process, so this global var is accessible/consistent
const nextSlotAt = new Map<JobBoard, number>();

// Takes the board's next start slot before waiting, so concurrent workers never get the same slot.
async function waitForBoardSlot(board: JobBoard): Promise<void> {
  const now = Date.now();
  const slot = Math.max(nextSlotAt.get(board) ?? 0, now);
  nextSlotAt.set(board, slot + REQUEST_INTERVAL_MS);
  if (slot > now) await sleep(slot - now);
}

// The host a company's requests go to. A Workday tenant's sites share one ("cba.wd3"), and Greenhouse, Lever, Ashby and
// Workable boards all share their board's API host; BambooHR and Teamtailor give each company its own.
export function companyHost(jobBoard: JobBoard, companyBoardId: string): string {
  if (jobBoard === "workday") return `workday:${companyBoardId.split("/")[0]!.toLowerCase()}`;
  if (jobBoard === "bamboohr" || jobBoard === "teamtailor") return `${jobBoard}:${companyBoardId.toLowerCase()}`;
  return jobBoard;
}

const hostRuns = new Map<string, Promise<void>>(); // host -> the last run queued on it

// Runs fn once every run queued before it on the same host has finished, so concurrent sync workers never send one
// host more than one company's requests at a time.
export async function withHostLock<T>(host: string, fn: () => Promise<T>): Promise<T> {
  const previous = hostRuns.get(host) ?? Promise.resolve();
  const run = previous.then(fn);
  const done = run.then(
    () => {},
    () => {},
  );
  hostRuns.set(host, done);
  try {
    return await run;
  } finally {
    if (hostRuns.get(host) === done) hostRuns.delete(host);
  }
}

// ingests jobs for a company in a given job board
export function ingestCompany(
  company: Company,
  lastAttempt = true,
): Promise<string[]> {
  return withHostLock(companyHost(company.job_board, company.company_board_id), () =>
    ingestOneCompany(company, lastAttempt),
  );
}

async function ingestOneCompany(
  company: Company,
  lastAttempt: boolean,
): Promise<string[]> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const errors: string[] = [];

  await waitForBoardSlot(company.job_board);
  const ingestedAt = new Date().toISOString();
  const fetched = await fetchJobs(company.job_board, company.company_board_id); // fan out based on switch
  if (!fetched.ok) {
    const fetchError = `${label}: fetch failed: ${fetched.reason}`;
    if (!lastAttempt) return [fetchError];
    const countError = await countFailedNight(company.id);
    return countError
      ? [fetchError, `${label}: counting the failure failed: ${countError}`]
      : [fetchError];
  }

  // Keep the date that was stored for an already fetched job.
  let stored: StoredJobs = new Map();
  try {
    stored = await loadStoredJobs(
      company.id,
      hasSeparateDescriptions(company.job_board),
    );
  } catch (err) {
    errors.push(
      `${label}: ${errorMessage(err)}`,
    );
  }
  const storedDates = new Map(
    [...stored].map(([id, job]) => [id, job.lastUpdated]),
  );
  const storedDescriptions = new Map(
    [...stored].flatMap(([id, job]) =>
      job.description ? [[id, job.description] as const] : [],
    ),
  );

  // Filter old jobs
  const rows = filterJobs(
    company.id,
    fetched.jobs,
    Date.parse(ingestedAt),
    storedDates,
    storedDescriptions,
  );
  for (const row of rows) row.company_name = company.name;

  // Log per company health for loggin
  const statusError = await recordFetched(
    company.id,
    rows.length > 0,
    ingestedAt,
  );
  if (statusError)
    errors.push(`${label}: recording the fetch failed: ${statusError}`);

  // Fetch nested descritpions for any that don't have one yet
  if (hasSeparateDescriptions(company.job_board))
    await fillDescriptions(company, company.job_board, rows);

  // Rekey jobs that changed time
  const storedError = await rekeyStoredJobs(company.id, rows, stored);
  if (storedError)
    errors.push(`${label}: matching stored jobs failed: ${storedError}`);

  const changed = rowsToSave(rows, stored);
  for (let start = 0; start < changed.length; start += SAVE_BATCH_SIZE) {
    const saveError = await saveBatch(
      changed.slice(start, start + SAVE_BATCH_SIZE),
    );
    if (saveError) errors.push(`${label}: saving jobs failed: ${saveError}`);
  }

  // Only the rows just saved are live (i.e. were fetched today)
  const liveIds = new Set(rows.map((row) => row.board_job_id));
  const deleteError = await deleteClosedJobs(company, liveIds);
  if (deleteError)
    errors.push(`${label}: deleting closed jobs failed: ${deleteError}`);

  // Links the company's jobs whose titles already have standard titles OR put in gemini queue
  const linkError = await linkKnownTitles(company.id);
  if (linkError)
    console.error(`${label}: linking known titles failed: ${linkError}`);

  return errors;
}

// HELPERS

async function recordFetched(
  companyId: string,
  listsAustralianJobs: boolean,
  fetchedAt: string,
): Promise<string | null> {
  try {
    const { error } = await supabase
      .from("companies")
      .update({
        fetch_failures: 0,
        ...(listsAustralianJobs ? { last_au_job_at: fetchedAt } : {}),
      })
      .eq("id", companyId);
    return error ? error.message : null;
  } catch (err) {
    return errorMessage(err);
  }
}

async function countFailedNight(companyId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from("companies")
      .select("fetch_failures")
      .eq("id", companyId)
      .maybeSingle();
    if (error) return error.message;
    if (!data) return null; // deleted since it was queued
    const { error: updateError } = await supabase
      .from("companies")
      .update({ fetch_failures: (data.fetch_failures as number) + 1 })
      .eq("id", companyId);
    return updateError ? updateError.message : null;
  } catch (err) {
    return errorMessage(err);
  }
}

async function fillDescriptions(
  company: Company,
  board: DescriptionBoard,
  rows: JobRow[],
): Promise<void> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const missing = rows.filter(
    (row) => typeof row.raw_data.description !== "string",
  );
  if (missing.length === 0) return;

  let fetched = 0;
  const failures: string[] = [];
  for (const row of missing) {
    await sleep(PAGE_INTERVAL_MS);
    const res = await fetchDescription(
      board,
      company.company_board_id,
      row.board_job_id,
    );
    if (!res.ok) failures.push(`${row.board_job_id}: ${res.reason}`);
    else if (!res.description)
      failures.push(`${row.board_job_id}: detail has no description`);
    else {
      row.raw_data = { ...row.raw_data, description: res.description };
      fetched++;
    }
  }
  console.log(
    `${label}: fetched ${fetched}/${missing.length} missing descriptions`,
  );
  if (failures.length > 0)
    console.warn(
      `${label}: descriptions not fetched, tried again next night: ${failures.slice(0, 5).join("; ")}${failures.length > 5 ? ` and ${failures.length - 5} more` : ""}`,
    );
}

export function filterJobs(
  companyId: string,
  jobs: AtsJob[],
  now = Date.now(),
  storedDates: Map<string, string> = new Map(),
  storedDescriptions: Map<string, string> = new Map(),
): JobRow[] {
  // From the start of that day: Workday dates jobs to the day, so one posted 20 days ago is dated that day's midnight.
  const cutoff = Math.floor(daysBefore(now, MAX_JOB_AGE_DAYS) / DAY_MS) * DAY_MS;
  const seenKeys = new Set<string>();
  const rows: JobRow[] = [];
  for (const job of jobs) {
    if (job.country === null) continue;
    const lastUpdated =
      job.updatedAt ??
      storedDates.get(job.boardJobId) ??
      new Date(now).toISOString();
    if (Date.parse(lastUpdated) < cutoff) continue;
    const row = toJobRow(
      companyId,
      job,
      lastUpdated,
      storedDescriptions.get(job.boardJobId),
    );
    if (seenKeys.has(row.duplicate_key)) continue;
    seenKeys.add(row.duplicate_key);
    rows.push(row);
  }
  return rows;
}

function toJobRow(
  companyId: string,
  job: AtsJob,
  lastUpdated: string,
  storedDescription?: string,
): JobRow {
  return {
    company_id: companyId,
    board_job_id: job.boardJobId,
    duplicate_key: duplicateKey(
      job.title,
      companyId,
      job.city,
      job.state,
      job.sharedId,
      job.locationText,
    ),
    title: job.title,
    city: job.city,
    state: job.state,
    remote: job.remote,
    apply_url: job.applyUrl,
    raw_data:
      storedDescription && job.raw.description === undefined
        ? { ...job.raw, description: storedDescription }
        : job.raw,
    last_updated: lastUpdated,
  };
}

function duplicateKey(
  title: string,
  companyId: string,
  city: string | null,
  state: string | null,
  sharedId?: string | null,
  locationText?: string | null,
): string {
  return createHash("sha256")
    .update(
      (sharedId ?? title.toLowerCase() + companyId) +
        (
          locationText ??
          (city ? `${city}, ${state}` : state) ??
          ""
        ).toLowerCase(),
    )
    .digest("hex");
}

async function rekeyStoredJobs(
  companyId: string,
  rows: JobRow[],
  storedJobs: StoredJobs,
): Promise<string | null> {
  try {
    const failures: string[] = [];
    for (const row of rows) {
      const stored = storedJobs.get(row.board_job_id);
      if (stored === undefined || stored.duplicateKey === row.duplicate_key)
        continue;
      const { error } = await supabase
        .from("jobs")
        .update({ duplicate_key: row.duplicate_key })
        .eq("company_id", companyId)
        .eq("board_job_id", row.board_job_id);
      if (error) failures.push(`job ${row.board_job_id}: ${error.message}`);
    }
    return failures.length > 0 ? failures.join("; ") : null;
  } catch (err) {
    return errorMessage(err);
  }
}

// The rows that differ from what was saved last time, each with its content_hash set. Saving an unchanged job would
// rewrite it and its jobs.search, GIN and HNSW index entries for nothing.
export function rowsToSave(rows: JobRow[], stored: StoredJobs): JobRow[] {
  return rows.filter((row) => {
    const { content_hash: _, ...content } = row;
    row.content_hash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
    return stored.get(row.board_job_id)?.contentHash !== row.content_hash;
  });
}

async function saveBatch(batch: JobRow[]): Promise<string | null> {
  const batchError = await upsertJobs(batch);
  if (!batchError) return null;

  // retry one row at a time so a bad row doesn't stop the rest of the batch saving.
  const rowErrors: string[] = [];
  for (const row of batch) {
    const rowError = await upsertJobs([row]);
    if (rowError)
      rowErrors.push(`job ${row.board_job_id} ("${row.title}"): ${rowError}`);
  }
  return rowErrors.length > 0 ? rowErrors.join("; ") : null;
}

async function upsertJobs(rows: JobRow[]): Promise<string | null> {
  try {
    const { error } = await supabase
      .from("jobs")
      .upsert(rows, { onConflict: "duplicate_key" }); // When a job is reposted etc. just update it instead of adding a new entry/erroring.
    return error ? error.message : null;
  } catch (err) {
    return errorMessage(err);
  }
}

async function deleteClosedJobs(
  company: Company,
  liveIds: Set<string>,
): Promise<string | null> {
  try {
    if (liveIds.size === 0) {
      const { error } = await supabase
        .from("jobs")
        .delete()
        .eq("company_id", company.id);
      if (error) throw new Error(error.message);
      return null;
    }

    const storedIds = [...(await loadStoredJobs(company.id)).keys()];
    const closedIds = storedIds.filter((id) => !liveIds.has(id));
    for (let start = 0; start < closedIds.length; start += DELETE_BATCH_SIZE) {
      const { error } = await supabase
        .from("jobs")
        .delete()
        .eq("company_id", company.id)
        .in("board_job_id", closedIds.slice(start, start + DELETE_BATCH_SIZE));
      if (error) throw new Error(error.message);
    }
    return null;
  } catch (err) {
    return errorMessage(err);
  }
}

async function loadStoredJobs(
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

export async function loadCompanies(): Promise<Company[]> {
  const limit = readIngestLimit();
  const companies: Company[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const pageSize = limit
      ? Math.min(PAGE_SIZE, limit - companies.length)
      : PAGE_SIZE;
    if (pageSize <= 0) break;

    const { data, error } = await supabase
      .from("companies")
      .select("id, name, job_board, company_board_id")
      .order("id")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Could not load companies: ${error.message}`);

    companies.push(...(data as Company[]));
    if (data.length < pageSize) break;
  }
  return companies;
}

function readIngestLimit(): number | null {
  const raw = process.env.INGEST_LIMIT?.trim();
  if (!raw) return null;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error(
      `INGEST_LIMIT must be a positive integer, got "${process.env.INGEST_LIMIT}"`,
    );
  }
  return limit;
}
