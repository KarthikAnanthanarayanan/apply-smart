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

const PAGE_SIZE = 1_000; // how many companies are read from db at once.
const REQUEST_INTERVAL_MS = 1_000; // 1s gap b/w requests so we don't get rate-limited.
const SAVE_BATCH_SIZE = 50; // how many jobs are saved at one time in the table.
const DELETE_BATCH_SIZE = 100; // how many stale jobs are deleted at one time.
const MAX_JOB_AGE_DAYS = 20; // jobs not updated on the board within this many days are deleted.

export interface Company {
  id: string;
  name: string;
  job_board: JobBoard;
  company_board_id: string;
}

interface JobRow {
  company_id: string;
  board_job_id: string;
  duplicate_key: string;
  title: string;
  city: string | null;
  state: string | null;
  country: string | null;
  remote: boolean;
  apply_url: string | null;
  raw_data: Record<string, unknown>;
  last_updated: string;
}

type StoredJobs = Map<string, { duplicateKey: string; lastUpdated: string; description?: string | null }>;

// When each board's next company may start. All sync workers run in one process, so companies on one board start
// at least REQUEST_INTERVAL_MS apart even when several run at once.
const nextSlotAt = new Map<JobBoard, number>();

// Takes the board's next start slot before waiting, so concurrent workers never get the same slot.
async function waitForBoardSlot(board: JobBoard): Promise<void> {
  const now = Date.now();
  const slot = Math.max(nextSlotAt.get(board) ?? 0, now);
  nextSlotAt.set(board, slot + REQUEST_INTERVAL_MS);
  if (slot > now) await sleep(slot - now);
}

// Returns every error hit, so one failure never stops the later saves/deletes. index.ts throws them.
// lastAttempt is whether pg-boss won't retry this company tonight: only then does a failed fetch count towards the
// nights in a row it has failed (companies.fetch_failures), which cleanse-data deletes it after.
export async function ingestCompany(company: Company, lastAttempt = true): Promise<string[]> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const errors: string[] = [];

  await waitForBoardSlot(company.job_board);
  const ingestedAt = new Date().toISOString();
  const fetched = await fetchJobs(company.job_board, company.company_board_id);
  if (!fetched.ok) {
    const fetchError = `${label}: fetch failed: ${fetched.reason}`;
    if (!lastAttempt) return [fetchError];
    const countError = await countFailedNight(company.id);
    return countError ? [fetchError, `${label}: counting the failure failed: ${countError}`] : [fetchError];
  }

  // A job the board gives no date for keeps the date it was first stored with, so it ages out like any other.
  // If the stored jobs can't be loaded, such a job is dated now.
  let stored: StoredJobs = new Map();
  try {
    stored = await loadStoredJobs(company.id, hasSeparateDescriptions(company.job_board));
  } catch (err) {
    errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const storedDates = new Map([...stored].map(([id, job]) => [id, job.lastUpdated]));
  const storedDescriptions = new Map(
    [...stored].flatMap(([id, job]) => (job.description ? [[id, job.description] as const] : [])),
  );
  // Ages are measured from when the fetch started: Workday's "Posted 20 Days Ago" is dated from the fetch, so a
  // later clock would push a 20-day-old job just past the cutoff.
  const filtered = filterJobs(company.id, fetched.jobs, Date.parse(ingestedAt), storedDates, storedDescriptions);
  // A job another board of the same organisation already saved has the same key: the first board keeps it,
  // so it isn't listed twice, and this board's copy counts as a duplicate (and any earlier copy of it goes).
  const claimedError = await keepFirstBoardsCopy(company.id, filtered);
  if (claimedError)
    errors.push(`${label}: checking other boards failed: ${claimedError}`);
  const { rows, outcomes } = filtered;
  const count = (outcome: JobOutcome) =>
    outcomes.filter((o) => o === outcome).length;
  console.log(
    `${label}: fetched ${fetched.jobs.length}, not Australian ${count("DROPPED_LOCATION")}, too old ${count("DROPPED_AGE")}, duplicates ${count("DROPPED_DUPLICATE")}, kept ${count("KEPT")}`,
  );

  // Any current Australian job counts, even one another board of the organisation lists.
  const listsAustralianJobs = outcomes.some((o) => o === "KEPT" || o === "DROPPED_DUPLICATE");
  const statusError = await recordFetched(company.id, listsAustralianJobs, ingestedAt);
  if (statusError) errors.push(`${label}: recording the fetch failed: ${statusError}`);

  if (hasSeparateDescriptions(company.job_board)) await fillDescriptions(company, company.job_board, rows);

  const storedError = await rekeyStoredJobs(company.id, rows, stored);
  if (storedError)
    errors.push(`${label}: matching stored jobs failed: ${storedError}`);

  for (let start = 0; start < rows.length; start += SAVE_BATCH_SIZE) {
    const saveError = await saveBatch(
      rows.slice(start, start + SAVE_BATCH_SIZE),
    );
    if (saveError) errors.push(`${label}: saving jobs failed: ${saveError}`);
  }

  // Only the rows just saved are live. A duplicate's own stored row goes: the row it collapsed into stands for it,
  // and keeping it would leave the same job listed twice once its key changes.
  const liveIds = new Set(rows.map((row) => row.board_job_id));
  const deleteError = await deleteClosedJobs(company, liveIds);
  if (deleteError)
    errors.push(`${label}: deleting closed jobs failed: ${deleteError}`);

  // Links the company's jobs whose titles already have standard titles; the rest wait for tag-job-titles.
  const linkError = await linkKnownTitles(company.id);
  if (linkError)
    console.error(`${label}: linking known titles failed: ${linkError}`);

  return errors;
}

// A successful fetch resets the nights-in-a-row failure count, and one listing an Australian job moves
// last_au_job_at, which cleanse-data deletes the company 30 days after. Returns the error message, or null.
async function recordFetched(
  companyId: string,
  listsAustralianJobs: boolean,
  fetchedAt: string,
): Promise<string | null> {
  try {
    const { error } = await supabase
      .from("companies")
      .update({ fetch_failures: 0, ...(listsAustralianJobs ? { last_au_job_at: fetchedAt } : {}) })
      .eq("id", companyId);
    return error ? error.message : null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// One more night in a row the company's fetch failed. Each company is synced by one worker at a time, so reading
// then writing the count can't lose an increment. Returns the error message, or null.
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
    return err instanceof Error ? err.message : String(err);
  }
}

// Workday and BambooHR listings have no descriptions, so each kept job without one gets it from its own page and
// keeps it from then on (filterJobs copies the stored one forward). The company's host gets one request at a time,
// PAGE_INTERVAL_MS apart, and a 429 or 503 is retried with backoff in fetchDescription. A job whose description
// can't be fetched is saved without one and tried again the next night.
async function fillDescriptions(company: Company, board: DescriptionBoard, rows: JobRow[]): Promise<void> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const missing = rows.filter((row) => typeof row.raw_data.description !== "string");
  if (missing.length === 0) return;

  let fetched = 0;
  const failures: string[] = [];
  for (const row of missing) {
    await sleep(PAGE_INTERVAL_MS);
    const res = await fetchDescription(board, company.company_board_id, row.board_job_id);
    if (!res.ok) failures.push(`${row.board_job_id}: ${res.reason}`);
    else if (!res.description) failures.push(`${row.board_job_id}: detail has no description`);
    else {
      row.raw_data = { ...row.raw_data, description: res.description };
      fetched++;
    }
  }
  console.log(`${label}: fetched ${fetched}/${missing.length} missing descriptions`);
  if (failures.length > 0)
    console.warn(`${label}: descriptions not fetched, tried again next night: ${failures.slice(0, 5).join("; ")}${failures.length > 5 ? ` and ${failures.length - 5} more` : ""}`);
}

type JobOutcome =
  | "KEPT"
  | "DROPPED_LOCATION"
  | "DROPPED_AGE"
  | "DROPPED_DUPLICATE";

// Only Australian jobs updated in the last MAX_JOB_AGE_DAYS are kept (country is null when it's not Australian),
// once per duplicate_key. outcomes[i] is the outcome of jobs[i].
// A job's date is the board's, else the date it was first stored with (storedDates, by board_job_id), else now.
// A job whose listing has no description keeps the one stored for it (storedDescriptions, by board_job_id).
export function filterJobs(
  companyId: string,
  jobs: AtsJob[],
  now = Date.now(),
  storedDates: Map<string, string> = new Map(),
  storedDescriptions: Map<string, string> = new Map(),
): { rows: JobRow[]; outcomes: JobOutcome[] } {
  const cutoff = now - MAX_JOB_AGE_DAYS * 24 * 60 * 60 * 1000;
  const seenKeys = new Set<string>();
  const rows: JobRow[] = [];
  const outcomes = jobs.map((job): JobOutcome => {
    if (job.country === null) return "DROPPED_LOCATION";
    const lastUpdated =
      job.updatedAt ?? storedDates.get(job.boardJobId) ?? new Date(now).toISOString();
    if (Date.parse(lastUpdated) < cutoff) return "DROPPED_AGE";
    const row = toJobRow(companyId, job, lastUpdated, storedDescriptions.get(job.boardJobId));
    if (seenKeys.has(row.duplicate_key)) return "DROPPED_DUPLICATE";
    seenKeys.add(row.duplicate_key);
    rows.push(row);
    return "KEPT";
  });
  return { rows, outcomes };
}

// Drops the rows whose key another company already holds, marking them DROPPED_DUPLICATE. Never throws.
async function keepFirstBoardsCopy(
  companyId: string,
  filtered: ReturnType<typeof filterJobs>,
): Promise<string | null> {
  try {
    const claimed = new Set<string>();
    const keys = filtered.rows.map((row) => row.duplicate_key);
    for (let start = 0; start < keys.length; start += DELETE_BATCH_SIZE) {
      const { data, error } = await supabase
        .from("jobs")
        .select("duplicate_key")
        .in("duplicate_key", keys.slice(start, start + DELETE_BATCH_SIZE))
        .neq("company_id", companyId);
      if (error) throw new Error(error.message);
      for (const row of data) claimed.add(row.duplicate_key as string);
    }
    if (claimed.size === 0) return null;

    let kept = 0;
    filtered.outcomes = filtered.outcomes.map((outcome) => {
      if (outcome !== "KEPT") return outcome;
      const row = filtered.rows[kept++]!;
      if (!claimed.has(row.duplicate_key)) return outcome;
      return "DROPPED_DUPLICATE";
    });
    filtered.rows = filtered.rows.filter(
      (row) => !claimed.has(row.duplicate_key),
    );
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function toJobRow(companyId: string, job: AtsJob, lastUpdated: string, storedDescription?: string): JobRow {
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
    country: job.country,
    remote: job.remote,
    apply_url: job.applyUrl,
    raw_data: storedDescription && job.raw.description === undefined ? { ...job.raw, description: storedDescription } : job.raw,
    last_updated: lastUpdated,
  };
}

// to dedup per job per board: the board's shared job id if it has one, otherwise the title within the company,
// plus the place: the board's own location text when it gives one, which tells sites in one city apart
// ("St Leonards, Sydney" vs "Campbelltown, Sydney"), else the city with its state ("Hamilton, Victoria" vs
// "Hamilton, New South Wales"), else the state ("Queensland" vs "Australia").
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
        (locationText ?? (city ? `${city}, ${state}` : state) ?? "").toLowerCase(),
    )
    .digest("hex");
}

// A stored posting whose key changed (its city moved) would otherwise be inserted as a new row and hit the
// (company_id, board_job_id) constraint, so it takes its new key first.
// Returns the error messages joined, or null on success. Never throws.
async function rekeyStoredJobs(
  companyId: string,
  rows: JobRow[],
  storedJobs: StoredJobs,
): Promise<string | null> {
  try {
    const failures: string[] = [];
    for (const row of rows) {
      const stored = storedJobs.get(row.board_job_id);
      if (stored === undefined || stored.duplicateKey === row.duplicate_key) continue;
      const { error } = await supabase
        .from("jobs")
        .update({ duplicate_key: row.duplicate_key })
        .eq("company_id", companyId)
        .eq("board_job_id", row.board_job_id);
      if (error) failures.push(`job ${row.board_job_id}: ${error.message}`);
    }
    return failures.length > 0 ? failures.join("; ") : null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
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

// Returns the error message, or null on success. Never throws.
async function upsertJobs(rows: JobRow[]): Promise<string | null> {
  try {
    const { error } = await supabase
      .from("jobs")
      .upsert(rows, { onConflict: "duplicate_key" }); // When a job is reposted etc. just update it instead of adding a new entry/erroring.
    return error ? error.message : null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// Deletes the company's stored jobs that aren't among the rows just saved: closed, too old, not Australian or duplicates.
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
    return err instanceof Error ? err.message : String(err);
  }
}

// board_job_id -> duplicate_key, last_updated and, withDescriptions, raw_data.description of the company's stored jobs.
async function loadStoredJobs(companyId: string, withDescriptions = false): Promise<StoredJobs> {
  const jobs: StoredJobs = new Map();
  const columns = `board_job_id, duplicate_key, last_updated${withDescriptions ? ", description:raw_data->>description" : ""}`;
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

// INGEST_LIMIT caps how many companies a dispatch loads, for trying ingestion on a few.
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
