import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { loadFetchFailures, updateCompany } from "../../../../database/queries/companies.js";
import {
  deleteCompanyJobs,
  deleteCompanyJobsById,
  loadStoredJobs,
  rekeyJob,
  upsertJobRows,
  type StoredJobs,
} from "../../../../database/queries/jobs.js";
import { DESCRIPTION_FETCHERS, fetchJobs, hasSeparateDescriptions, type DescriptionBoard } from "../boards/index.js";
import { webUrlOrNull, type AtsJob, type JobBoard } from "../boards/shared/http.js";
import { waitForBoardSlot } from "../boards/shared/boardTurn.js";
import { errorMessage } from "../../shared/errors.js";
import { storedRaw } from "./jobContent.js";
import { repeatedParagraphs } from "./adSections.js";
import { saysApplicationsClosed } from "./notAnOpening.js";
import { adMetadata } from "../metadata.js";
import { settings } from "../../shared/env.js";

export interface Company {
  id: string;
  name: string;
  job_board: JobBoard;
  company_board_id: string;
  emptied_at?: string | null; // for deleting companies that show no jobs (1 day grace + follow-through)
}

export interface JobRow {
  company_id: string;
  company_name?: string | null;
  board_job_id: string;
  duplicate_key: string; // is this same job as another row?
  title: string;
  city: string | null;
  state: string | null;
  apply_url: string | null;
  raw_data: Record<string, unknown>;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string;
  content_hash?: string; // has this job's description changed since last time?
}

// worker function that runs for every board queue (the caller takes the board's turn, withBoardTurn)
export async function ingestCompany(company: Company, lastAttempt: boolean): Promise<string[]> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const errors: string[] = [];

  // jobs already stored in the db
  let stored: StoredJobs = new Map();
  try {
    stored = await loadStoredJobs(company.id, hasSeparateDescriptions(company.job_board)); // for selecting how to load descriptions in the db
  } catch (err) {
    // a database failure says nothing about the board, so it doesn't count towards fetch_failures
    errors.push(`${label}: ${errorMessage(err)}`);
    return errors;
  }

  const ingestedAt = new Date().toISOString();
  // fetch existing JobIds for current knownBoard stored in localStorage for the current async workers
  const fetched = await fetchJobs(company.job_board, company.company_board_id, new Set(stored.keys()));
  if (!fetched.ok) {
    const fetchError = `${label}: fetch failed: ${fetched.reason}`;
    if (!lastAttempt) return [fetchError];
    const countError = await addFetchFailure(company.id); // again if it fails on last attempt, we count as a fetchError
    return countError ? [fetchError, `${label}: counting the failure failed: ${countError}`] : [fetchError];
  }

  let rows = filterJobs(company.id, fetched.jobs, Date.parse(ingestedAt), stored); // Australia/null filter, no valid apply link and dups
  // A Prosple role keeps the employer it names, else Prosple as backup and every other job is company's own
  for (const row of rows) row.company_name ||= company.name; // company.name IS WHERE PROSPLE comes from as backup

  const statusError = await updateCompany(company.id, { fetch_failures: 0 }).catch(errorMessage);
  if (statusError) errors.push(`${label}: recording the fetch failed: ${statusError}`);

  // Fetch nested descriptions for any that don't have one yet and the fetcher read each job's metadata before its ad is fetched
  if (hasSeparateDescriptions(company.job_board)) {
    await fillDescriptions(company, company.job_board, rows);
    for (const row of rows) {
      if (row.work_mode !== null && row.employment_type !== null) continue;
      const ad = adMetadata(row.raw_data);
      // rewrite metadata after re-fetching nested
      row.work_mode ??= ad.workMode;
      row.employment_type ??= ad.employmentType;
    }
  }
  rows = rows.filter((row) => !saysApplicationsClosed(row.raw_data));

  // Re-key job if duplicate_key has changed DUE to location change etc. (i.e. just upsert the new key)
  try {
    const failures: string[] = [];
    for (const row of rows) {
      const storedJob = stored.get(row.board_job_id); // storedJob only has that company's job so board_job_id is unique
      if (storedJob === undefined || storedJob.duplicateKey === row.duplicate_key) continue;
      const error = await rekeyJob(company.id, row.board_job_id, row.duplicate_key);
      if (error) failures.push(`job ${row.board_job_id}: ${error}`);
    }
    if (failures.length > 0) errors.push(`${label}: matching stored jobs failed: ${failures.join("; ")}`);
  } catch (err) {
    errors.push(`${label}: matching stored jobs failed: ${errorMessage(err)}`);
  }

  const changed = rowsToSave(rows, stored);

  // Employer: job1, job2 ... (employer is only there because of Prosple)
  const ads = new Map<string, JobRow[]>();
  for (const row of rows) {
    const employer = row.company_name!.trim().toLowerCase();
    if (!ads.has(employer)) ads.set(employer, []);
    ads.get(employer)!.push(row);
  }
  // job: its employer's boilerplate (paragraphs repeated across that employer's ads)
  const boilerplate = new Map<JobRow, Set<string>>();
  for (const jobs of ads.values()) {
    const paragraphs = repeatedParagraphs(jobs.map((job) => job.raw_data));
    for (const job of jobs) boilerplate.set(job, paragraphs);
  }
  // clean all raw_jobs using that boilerplate (jobs have raw_data rewritten)
  for (const row of changed)
    row.raw_data = storedRaw(row.title, row.raw_data, { employmentType: row.employment_type, repeated: boilerplate.get(row) });

  // Save in batches with a time interval b/w them for db breather
  for (let start = 0; start < changed.length; start += settings.ingestSaveBatchSize) {
    if (start > 0 && settings.ingestSavePauseMs > 0) await sleep(settings.ingestSavePauseMs);
    const batch = changed.slice(start, start + settings.ingestSaveBatchSize);
    if (!(await upsertJobRows(batch).catch(errorMessage))) continue; // don't avoid all batches failing if one messed up
    for (const row of batch) {
      const rowError = await upsertJobRows([row]).catch(errorMessage); // fallback is to save one job at a time
      if (rowError) errors.push(`${label}: saving job ${row.board_job_id} ("${row.title}") failed: ${rowError}`);
    }
  }

  // Cleanup jobs that have closed using tonight as the source of truth
  const liveIds = new Set(rows.map((row) => row.board_job_id));
  let deleteError: string | null = null;
  try {
    if (liveIds.size === 0 && stored.size > 0 && !company.emptied_at) {
      console.warn(`${label}: listed no open job, keeping its jobs until it lists none again`); // 1 day grace for emptied_at
      deleteError = await updateCompany(company.id, { emptied_at: ingestedAt });
    } else if (liveIds.size === 0) {
      await deleteCompanyJobs(company.id); // dekete company jobs after grace period
    } else {
      if (company.emptied_at) deleteError = await updateCompany(company.id, { emptied_at: null }); // reset emptied_at
      if (!deleteError) {
        const storedIds = [...(await loadStoredJobs(company.id)).keys()];
        await deleteCompanyJobsById(
          company.id,
          storedIds.filter((id) => !liveIds.has(id)),
        );
      }
    }
  } catch (err) {
    deleteError = errorMessage(err);
  }
  if (deleteError) errors.push(`${label}: deleting closed jobs failed: ${deleteError}`);

  return errors;
}

// fetch_failures counts nights, not attempts: only a night's last attempt adds one.
async function addFetchFailure(companyId: string): Promise<string | null> {
  try {
    const { failures, error } = await loadFetchFailures(companyId);
    if (error) return error;
    if (failures === null) return null; // deleted since it was queued
    return await updateCompany(companyId, { fetch_failures: failures + 1 });
  } catch (err) {
    return errorMessage(err);
  }
}

const MAX_LIMITED_IN_A_ROW = 5;

// Nested fetch for descrption
export async function fillDescriptions(company: Company, board: DescriptionBoard, rows: JobRow[]): Promise<void> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const missing = rows.filter((row) => typeof row.raw_data.description !== "string"); // see if raw_description is missing
  if (missing.length === 0) return;

  let fetched = 0;
  let limitedInARow = 0;
  const failures: string[] = [];
  for (const [i, row] of missing.entries()) {
    await waitForBoardSlot(board);
    const res = await DESCRIPTION_FETCHERS[board](company.company_board_id, row.board_job_id);
    // Expo backoff
    limitedInARow = !res.ok && (res.status === 429 || res.status === 503) ? limitedInARow + 1 : 0;
    if (limitedInARow >= MAX_LIMITED_IN_A_ROW) {
      failures.push(
        `${row.board_job_id}: ${!res.ok ? res.reason : ""}`,
        `stopped after ${MAX_LIMITED_IN_A_ROW} refused in a row, ${missing.length - i - 1} left`,
      );
      break;
    }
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

export function filterJobs(companyId: string, jobs: AtsJob[], now: number, stored: StoredJobs = new Map()): JobRow[] {
  const seenKeys = new Set<string>();
  const rows: JobRow[] = [];
  for (const job of jobs) {
    // A job outside Australia, or with no link to apply through, isn't listed.
    if (job.country === null || webUrlOrNull(job.applyUrl) === null) continue;
    const storedJob = stored.get(job.boardJobId);
    const place = job.locationText ?? (job.city ? `${job.city}, ${job.state}` : job.state) ?? "";
    const row: JobRow = {
      company_id: companyId,
      ...(job.companyName !== undefined ? { company_name: job.companyName } : {}),
      board_job_id: job.boardJobId,
      duplicate_key: createHash("sha256")
        .update((job.sharedId ?? job.title.toLowerCase()) + companyId + place.toLowerCase())
        .digest("hex"),
      title: job.title,
      city: job.city,
      state: job.state,
      apply_url: webUrlOrNull(job.applyUrl),
      raw_data: storedJob?.description && job.raw.description === undefined ? { ...job.raw, description: storedJob.description } : job.raw,
      work_mode: job.metadata.workMode,
      employment_type: job.metadata.employmentType,
      // The board's posting date, else the one stored on an earlier night (Workday's "30+ Days Ago" is no longer exact),
      posted_at: job.metadata.postedAt ?? storedJob?.postedAt ?? job.updatedAt ?? new Date(now).toISOString(),
    };
    if (seenKeys.has(row.duplicate_key)) continue;
    seenKeys.add(row.duplicate_key);
    rows.push(row);
  }
  return rows;
}

// Converts to db writable rows
export function rowsToSave(rows: JobRow[], stored: StoredJobs): JobRow[] {
  return rows.filter((row) => {
    const { content_hash: _, ...content } = row;
    row.content_hash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
    return stored.get(row.board_job_id)?.contentHash !== row.content_hash;
  });
}
