import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  loadCompanies as loadCompanyRows,
  loadFetchFailures,
  renameCompany,
  updateCompany,
} from "../../../../database/queries/companies.js";
import {
  deleteCompanyJobs,
  deleteCompanyJobsById,
  loadOwnPostingKeys,
  loadStoredJobs,
  postingKey,
  rekeyJob,
  upsertJobRows,
  type StoredJobs,
} from "../../../../database/queries/jobs.js";
import { fetchDescription, fetchJobs, hasSeparateDescriptions, type DescriptionBoard } from "../boards/index.js";
import { PAGE_INTERVAL_MS, webUrlOrNull, type AtsJob, type FetchJobsResult, type JobBoard } from "../boards/shared/http.js";
import { errorMessage } from "../../shared/errors.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { embedJobContents, embedJobSummaries, embedJobTitles } from "../../ai/embeddings/embeddings.js";
import { READ_VERSION, storedRaw, withReadFacts } from "./jobContent.js";
import { repeatedParagraphs } from "./adSections.js";
import { renamedTo } from "../companyNames.js";
import { saysApplicationsClosed } from "./notAnOpening.js";
import { adMetadata } from "../metadata.js";
import { numberSettings } from "../../shared/env.js";
import { leaveToProsple, removeEmployerCopies } from "./prospleDuplicates.js";

const REQUEST_INTERVAL_MS = 1_000; // 1s gap b/w requests so we don't get rate-limited.
const SAVE_BATCH_SIZE = 50; // how many jobs are saved at one time in the table.

export interface Company {
  id: string;
  name: string;
  job_board: JobBoard;
  company_board_id: string;
}

interface JobRow {
  company_id: string;
  company_name?: string | null; // copied from companies so the keyword filter can match it, or the employer Prosple names
  board_job_id: string;
  duplicate_key: string;
  title: string;
  city: string | null;
  state: string | null;
  more_places: number; // how many other places in Australia it's in
  apply_url: string | null;
  raw_data: Record<string, unknown>;
  last_updated: string;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string | null;
  content_hash?: string; // set by rowsToSave
}

// When each board's next company may start. All sync workers run in one process, so this global var is accessible/consistent
const nextSlotAt = new Map<JobBoard, number>();

// Takes the board's next start slot before waiting, so concurrent workers never get the same slot.
async function waitForBoardSlot(board: JobBoard): Promise<void> {
  const now = Date.now();
  const slot = Math.max(nextSlotAt.get(board) ?? 0, now);
  nextSlotAt.set(board, slot + REQUEST_INTERVAL_MS);
  if (slot > now) await sleep(slot - now);
}

const OWN_HOST_BOARDS = new Set<JobBoard>(["bamboohr", "teamtailor"]);

// The host a company's requests go to. A Workday tenant's sites share one ("cba.wd3"), and Greenhouse, Lever, Ashby and
// Workable boards all share their board's API host; BambooHR and Teamtailor give each company its own.
export function companyHost(jobBoard: JobBoard, companyBoardId: string): string {
  if (jobBoard === "workday") return `workday:${companyBoardId.split("/")[0]!.toLowerCase()}`;
  if (OWN_HOST_BOARDS.has(jobBoard)) return `${jobBoard}:${companyBoardId.toLowerCase()}`;
  if (jobBoard === "lever" && companyBoardId.startsWith("eu/")) return "lever:eu";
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

// refetchAds: fetch again the ad of every job on a board whose ads are fetched one by one, instead of keeping the one
// saved: for reading every ad afresh after a change to how ads are read.
export interface IngestOptions {
  refetchAds?: boolean;
}

// ingests jobs for a company in a given job board
export function ingestCompany(company: Company, lastAttempt = true, options: IngestOptions = {}): Promise<string[]> {
  return withHostLock(companyHost(company.job_board, company.company_board_id), () => ingestOneCompany(company, lastAttempt, options));
}

async function ingestOneCompany(company: Company, lastAttempt: boolean, { refetchAds = false }: IngestOptions): Promise<string[]> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const errors: string[] = [];

  await waitForBoardSlot(company.job_board);
  const ingestedAt = new Date().toISOString();
  const fetched = await fetchJobs(company.job_board, company.company_board_id);
  if (!fetched.ok && fetched.skipped) return [];
  if (!fetched.ok) {
    const fetchError = `${label}: fetch failed: ${fetched.reason}`;
    if (!lastAttempt) return [fetchError];
    const countError = await countFailedNight(company.id);
    return countError ? [fetchError, `${label}: counting the failure failed: ${countError}`] : [fetchError];
  }

  const { name, error: renameError } = await syncCompanyName(company, fetched);
  if (renameError) errors.push(`${label}: ${renameError}`);

  // Keep the date that was stored for an already fetched job.
  let stored: StoredJobs = new Map();
  try {
    stored = await loadStoredJobs(company.id, hasSeparateDescriptions(company.job_board));
  } catch (err) {
    errors.push(`${label}: ${errorMessage(err)}`);
    const countError = lastAttempt ? await countFailedNight(company.id) : null;
    if (countError) errors.push(`${label}: counting the failure failed: ${countError}`);
    return errors;
  }
  const storedDates = new Map([...stored].map(([id, job]) => [id, job.lastUpdated]));
  // A posting date read on an earlier night, for a board that no longer gives it exactly (Workday's "30+ Days Ago").
  const storedPostedAt = new Map([...stored].flatMap(([id, job]) => (job.postedAt ? [[id, job.postedAt] as const] : [])));
  const storedDescriptions = new Map(
    refetchAds ? [] : [...stored].flatMap(([id, job]) => (job.description ? [[id, job.description] as const] : [])),
  );

  // Filter old jobs
  let rows = filterJobs(company.id, fetched.jobs, Date.parse(ingestedAt), storedDates, storedDescriptions, storedPostedAt);
  // A Prosple role keeps the employer it names (none, for a role Prosple names none for); every other board's jobs are
  // the company's own.
  for (const row of rows) if (row.company_name === undefined) row.company_name = name;

  if (THIRD_PARTY_BOARDS.has(company.job_board)) {
    try {
      const own = await loadOwnPostingKeys(name, [...THIRD_PARTY_BOARDS]);
      rows = withoutOwnPostings(rows, own);
    } catch (err) {
      errors.push(`${label}: ${errorMessage(err)}`);
    }
  }
  // A role Prosple lists too is Prosple's.
  if (company.job_board !== "prosple") {
    const left = await leaveToProsple(rows, name, company.job_board);
    rows = left.rows;
    if (left.error) errors.push(`${label}: ${left.error}`);
  }

  // Log per company health for loggin
  const statusError = await recordFetched(company.id, rows.length > 0, ingestedAt);
  if (statusError) errors.push(`${label}: recording the fetch failed: ${statusError}`);

  // Fetch nested descritpions for any that don't have one yet
  if (hasSeparateDescriptions(company.job_board)) {
    await fillDescriptions(company, company.job_board, rows);
    for (const row of rows) fillFromAd(row);
  }
  rows = rows.filter((row) => !saysApplicationsClosed(row.raw_data));

  // Rekey jobs that changed time
  const storedError = await rekeyStoredJobs(company.id, rows, stored);
  if (storedError) errors.push(`${label}: matching stored jobs failed: ${storedError}`);

  const changed = rowsToSave(rows, stored);
  // Read after hashing, so an unchanged job doesn't look changed: what's read from it is the same as when it was saved.
  // The hash covers every board field, so a change to one that isn't kept still saves the job again. A job's cleaned
  // ad leaves out the paragraphs its employer repeats across the ads fetched now.
  const repeated = repeatedByEmployer(rows, name);
  for (const row of changed)
    row.raw_data = storedRaw(
      withReadFacts(row.title, row.raw_data, { employmentType: row.employment_type, repeated: repeated.get(employerKey(row, name)) }),
    );
  for (let start = 0; start < changed.length; start += SAVE_BATCH_SIZE) {
    if (start > 0 && numberSettings.ingestSavePauseMs() > 0) await sleep(numberSettings.ingestSavePauseMs());
    const saveError = await saveBatch(changed.slice(start, start + SAVE_BATCH_SIZE));
    if (saveError) errors.push(`${label}: saving jobs failed: ${saveError}`);
  }
  await embedNewTitles(label, changed);
  await embedNewContents(label, changed);
  await embedNewSummaries(label, changed);

  // Only the rows just saved are live (i.e. were fetched today)
  const liveIds = new Set(rows.map((row) => row.board_job_id));
  const deleteError = await deleteClosedJobs(company, liveIds);
  if (deleteError) errors.push(`${label}: deleting closed jobs failed: ${deleteError}`);

  // Prosple's roles saved, an employer board's copy of one is deleted.
  if (company.job_board === "prosple") {
    try {
      const removed = await removeEmployerCopies(rows);
      if (removed.length > 0) console.log(`${label}: deleted ${removed.length} employer boards' copies of its roles`);
    } catch (err) {
      errors.push(`${label}: deleting employer boards' copies failed: ${errorMessage(err)}`);
    }
  }

  return errors;
}

// HELPERS

// Whose ad a job is, for the paragraphs an employer repeats across its ads: the employer a Prosple role names, else the
// company's own.
export function employerKey(row: Pick<JobRow, "company_name">, companyName: string): string {
  return (row.company_name ?? companyName).trim().toLowerCase();
}

// The paragraphs each employer repeats across these ads (repeatedParagraphs).
export function repeatedByEmployer(rows: Pick<JobRow, "company_name" | "raw_data">[], companyName: string): Map<string, Set<string>> {
  const ads = new Map<string, unknown[]>();
  for (const row of rows) {
    const key = employerKey(row, companyName);
    if (!ads.has(key)) ads.set(key, []);
    ads.get(key)!.push(row.raw_data);
  }
  return new Map([...ads].map(([key, raws]) => [key, repeatedParagraphs(raws)]));
}

// Embeds the titles of the saved jobs that no other job had, once each. A job whose title another job has took that
// one's embedding as it was saved, at no cost. A title that fails here is embedded by the nightly embed-job-titles
// step once the syncs finish.
export async function embedNewTitles(
  label: string,
  rows: Pick<JobRow, "title">[],
  embed: (titles: string[]) => Promise<{ errors: string[] }> = embedJobTitles,
): Promise<void> {
  if (rows.length === 0) return;
  try {
    const { errors } = await embed(rows.map((row) => row.title));
    for (const error of errors) console.warn(`${label}: embedding titles failed: ${error}`);
  } catch (err) {
    console.warn(`${label}: embedding titles failed: ${errorMessage(err)}`);
  }
}

// Embeds the content of the saved jobs that no other job shares, once per content key. One that fails here is embedded
// by the nightly embed-job-titles step.
export async function embedNewContents(
  label: string,
  rows: Pick<JobRow, "raw_data">[],
  embed: (keys: string[]) => Promise<{ errors: string[] }> = embedJobContents,
): Promise<void> {
  const keys = rows.flatMap((row) => (typeof row.raw_data.content_key === "string" ? [row.raw_data.content_key] : []));
  if (keys.length === 0) return;
  try {
    const { errors } = await embed(keys);
    for (const error of errors) console.warn(`${label}: embedding job contents failed: ${error}`);
  } catch (err) {
    console.warn(`${label}: embedding job contents failed: ${errorMessage(err)}`);
  }
}

// Embeds the summaries of the saved jobs that no other job shares, once each. One that fails here is embedded by the
// nightly embed-job-titles step.
export async function embedNewSummaries(
  label: string,
  rows: Pick<JobRow, "raw_data">[],
  embed: (summaries: string[]) => Promise<{ errors: string[] }> = embedJobSummaries,
): Promise<void> {
  const summaries = rows.flatMap((row) => (typeof row.raw_data.summary === "string" ? [row.raw_data.summary] : []));
  if (summaries.length === 0) return;
  try {
    const { errors } = await embed(summaries);
    for (const error of errors) console.warn(`${label}: embedding job summaries failed: ${error}`);
  } catch (err) {
    console.warn(`${label}: embedding job summaries failed: ${errorMessage(err)}`);
  }
}

// Boards that list jobs a company may also post on its own board: a job there that the company already lists, the same
// title in the same place, is left to the company's own posting.
const THIRD_PARTY_BOARDS = new Set<JobBoard>(["jobadder"]);

export function withoutOwnPostings(rows: JobRow[], own: Set<string>): JobRow[] {
  return rows.filter((row) => !own.has(postingKey(normaliseTitle(row.title), row.city, row.state)));
}

// The company's name after this fetch. A company still named with a placeholder is renamed, with its jobs, to the name
// its board gives.
export async function syncCompanyName(
  company: Company,
  fetched: FetchJobsResult,
  rename: typeof renameCompany = renameCompany,
): Promise<{ name: string; error: string | null }> {
  const renamed = renamedTo(company, fetched);
  if (!renamed) return { name: company.name, error: null };
  let error: string | null;
  try {
    error = await rename(company.id, renamed);
  } catch (err) {
    error = errorMessage(err);
  }
  return error ? { name: company.name, error: `renaming to "${renamed}" failed: ${error}` } : { name: renamed, error: null };
}

async function recordFetched(companyId: string, listsAustralianJobs: boolean, fetchedAt: string): Promise<string | null> {
  try {
    return await updateCompany(companyId, {
      fetch_failures: 0,
      ...(listsAustralianJobs ? { last_au_job_at: fetchedAt } : {}),
    });
  } catch (err) {
    return errorMessage(err);
  }
}

async function countFailedNight(companyId: string): Promise<string | null> {
  try {
    const { failures, error } = await loadFetchFailures(companyId);
    if (error) return error;
    if (failures === null) return null; // deleted since it was queued
    return await updateCompany(companyId, { fetch_failures: failures + 1 });
  } catch (err) {
    return errorMessage(err);
  }
}

// The fetcher read the job's metadata before its ad was fetched: what the ad says outright fills what the board's fields
// and title left empty.
export function fillFromAd(row: Pick<JobRow, "raw_data" | "work_mode" | "employment_type">): void {
  if (row.work_mode !== null && row.employment_type !== null) return;
  const ad = adMetadata(row.raw_data);
  row.work_mode ??= ad.workMode;
  row.employment_type ??= ad.employmentType;
}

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
  storedPostedAt: Map<string, string> = new Map(),
): JobRow[] {
  const seenKeys = new Set<string>();
  const rows: JobRow[] = [];
  for (const job of jobs) {
    // A job outside Australia, or with no link to apply through, isn't listed. (A job with no title never gets here:
    // every fetcher drops one, validJob.)
    if (job.country === null || webUrlOrNull(job.applyUrl) === null) continue;
    // Every job still listed is kept, however old. One the board gives no date for (BambooHR lists none) is dated
    // when first stored, so its date stays the same while it's listed.
    const lastUpdated = job.updatedAt ?? storedDates.get(job.boardJobId) ?? new Date(now).toISOString();
    const row = toJobRow(companyId, job, lastUpdated, storedDescriptions.get(job.boardJobId), storedPostedAt.get(job.boardJobId));
    if (seenKeys.has(row.duplicate_key)) continue;
    seenKeys.add(row.duplicate_key);
    rows.push(row);
  }
  return rows;
}

function toJobRow(companyId: string, job: AtsJob, lastUpdated: string, storedDescription?: string, storedPostedAt?: string): JobRow {
  return {
    company_id: companyId,
    ...(job.companyName !== undefined ? { company_name: job.companyName } : {}),
    board_job_id: job.boardJobId,
    duplicate_key: duplicateKey(job.title, companyId, job.city, job.state, job.sharedId, job.locationText),
    title: job.title,
    city: job.city,
    state: job.state,
    more_places: job.morePlaces ?? 0,
    apply_url: webUrlOrNull(job.applyUrl),
    raw_data: storedDescription && job.raw.description === undefined ? { ...job.raw, description: storedDescription } : job.raw,
    last_updated: lastUpdated,
    work_mode: job.metadata.workMode,
    employment_type: job.metadata.employmentType,
    posted_at: job.metadata.postedAt ?? storedPostedAt ?? null,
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
    .update((sharedId ?? title.toLowerCase() + companyId) + (locationText ?? (city ? `${city}, ${state}` : state) ?? "").toLowerCase())
    .digest("hex");
}

async function rekeyStoredJobs(companyId: string, rows: JobRow[], storedJobs: StoredJobs): Promise<string | null> {
  try {
    const failures: string[] = [];
    for (const row of rows) {
      const stored = storedJobs.get(row.board_job_id);
      if (stored === undefined || stored.duplicateKey === row.duplicate_key) continue;
      const error = await rekeyJob(companyId, row.board_job_id, row.duplicate_key);
      if (error) failures.push(`job ${row.board_job_id}: ${error}`);
    }
    return failures.length > 0 ? failures.join("; ") : null;
  } catch (err) {
    return errorMessage(err);
  }
}

// The rows that differ from what was saved last time, each with its content_hash set. Saving an unchanged job would
// rewrite it and its index entries for nothing. The hash covers the rules that read a job too (READ_VERSION), so new
// rules reach every stored job on the next run.
export function rowsToSave(rows: JobRow[], stored: StoredJobs): JobRow[] {
  return rows.filter((row) => {
    const { content_hash: _, ...content } = row;
    row.content_hash = createHash("sha256")
      .update(`${READ_VERSION}:${JSON.stringify(content)}`)
      .digest("hex");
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
    if (rowError) rowErrors.push(`job ${row.board_job_id} ("${row.title}"): ${rowError}`);
  }
  return rowErrors.length > 0 ? rowErrors.join("; ") : null;
}

async function upsertJobs(rows: JobRow[]): Promise<string | null> {
  try {
    return await upsertJobRows(rows);
  } catch (err) {
    return errorMessage(err);
  }
}

async function deleteClosedJobs(company: Company, liveIds: Set<string>): Promise<string | null> {
  try {
    if (liveIds.size === 0) {
      await deleteCompanyJobs(company.id);
      return null;
    }

    const storedIds = [...(await loadStoredJobs(company.id)).keys()];
    const closedIds = storedIds.filter((id) => !liveIds.has(id));
    await deleteCompanyJobsById(company.id, closedIds);
    return null;
  } catch (err) {
    return errorMessage(err);
  }
}

export async function loadCompanies(): Promise<Company[]> {
  return loadCompanyRows<Company>(numberSettings.ingestLimit());
}
