import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { loadFetchFailures, renameCompany, updateCompany } from "../../../../database/queries/companies.js";
import {
  deleteCompanyJobs,
  deleteCompanyJobsById,
  loadStoredJobs,
  rekeyJob,
  upsertJobRows,
  type StoredJobs,
} from "../../../../database/queries/jobs.js";
import { fetchDescription, fetchJobs, hasSeparateDescriptions, type DescriptionBoard } from "../boards/index.js";
import { knownBoard, webUrlOrNull, type AtsJob, type JobBoard } from "../boards/shared/http.js";
import { errorMessage } from "../../shared/errors.js";
import { READ_VERSION, storedRaw, withReadFacts } from "./jobContent.js";
import { repeatedParagraphs } from "./adSections.js";
import { normaliseCompanyName, tidyName } from "../companyNames.js";
import { saysApplicationsClosed } from "./notAnOpening.js";
import { adMetadata } from "../metadata.js";
import { settings } from "../../shared/env.js";

export interface Company {
  id: string;
  name: string;
  job_board: JobBoard;
  company_board_id: string;
  emptied_at?: string | null; // for deleting companies that show no jobs (1 day grace)
}

export interface JobRow {
  company_id: string;
  company_name?: string | null;
  board_job_id: string;
  duplicate_key: string;
  title: string;
  city: string | null;
  state: string | null;
  apply_url: string | null;
  raw_data: Record<string, unknown>;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string;
  content_hash?: string; // set by rowsToSave
}

// worker function that runs for every board queue (the caller takes the board's turn, withBoardTurn)
export async function ingestCompany(company: Company, lastAttempt: boolean): Promise<string[]> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const errors: string[] = [];

  // jobs already stored in the db
  let stored: StoredJobs = new Map();
  try {
    stored = await loadStoredJobs(company.id, hasSeparateDescriptions(company.job_board));
  } catch (err) {
    errors.push(`${label}: ${errorMessage(err)}`);
    const countError = lastAttempt ? await countFailedNight(company.id) : null;
    if (countError) errors.push(`${label}: counting the failure failed: ${countError}`);
    return errors;
  }

  const ingestedAt = new Date().toISOString();
  // A placeholder name: the board id, or its tidied form.
  const placeholder = company.name === company.company_board_id || company.name === tidyName(company.job_board, company.company_board_id);
  const known = { jobIds: new Set(stored.keys()), wantsName: placeholder };
  const fetched = await knownBoard.run(known, () => fetchJobs(company.job_board, company.company_board_id));
  if (!fetched.ok && fetched.skipped) return [];
  if (!fetched.ok) {
    const fetchError = `${label}: fetch failed: ${fetched.reason}`;
    if (!lastAttempt) return [fetchError];
    const countError = await countFailedNight(company.id);
    return countError ? [fetchError, `${label}: counting the failure failed: ${countError}`] : [fetchError];
  }

  // A company still named with a placeholder is renamed, with its jobs, to the name its board gives; any other name only
  // loses a legal form or bracketed region: a name set by the backfill, the audit or by hand otherwise stays.
  let name = company.name;
  const renamed = (placeholder && fetched.companyName && normaliseCompanyName(fetched.companyName)) || normaliseCompanyName(company.name);
  if (renamed !== company.name) {
    const renameError = await renameCompany(company.id, renamed).catch(errorMessage);
    if (renameError) errors.push(`${label}: renaming to "${renamed}" failed: ${renameError}`);
    else name = renamed;
  }

  let rows = filterJobs(company.id, fetched.jobs, Date.parse(ingestedAt), stored);
  // A Prosple role keeps the employer it names (none, for a role Prosple names none for); every other board's jobs are
  // the company's own.
  for (const row of rows) if (row.company_name === undefined) row.company_name = name;

  const statusError = await updateCompany(company.id, { fetch_failures: 0 }).catch(errorMessage);
  if (statusError) errors.push(`${label}: recording the fetch failed: ${statusError}`);

  // Fetch nested descritpions for any that don't have one yet. The fetcher read each job's metadata before its ad was
  // fetched: what the ad says outright fills what the board's fields and title left empty.
  if (hasSeparateDescriptions(company.job_board)) {
    await fillDescriptions(company, company.job_board, rows);
    for (const row of rows) {
      if (row.work_mode !== null && row.employment_type !== null) continue;
      const ad = adMetadata(row.raw_data);
      row.work_mode ??= ad.workMode;
      row.employment_type ??= ad.employmentType;
    }
  }
  rows = rows.filter((row) => !saysApplicationsClosed(row.raw_data));

  try {
    const failures: string[] = [];
    for (const row of rows) {
      const storedJob = stored.get(row.board_job_id);
      if (storedJob === undefined || storedJob.duplicateKey === row.duplicate_key) continue;
      const error = await rekeyJob(company.id, row.board_job_id, row.duplicate_key);
      if (error) failures.push(`job ${row.board_job_id}: ${error}`);
    }
    if (failures.length > 0) errors.push(`${label}: matching stored jobs failed: ${failures.join("; ")}`);
  } catch (err) {
    errors.push(`${label}: matching stored jobs failed: ${errorMessage(err)}`);
  }

  const changed = rowsToSave(rows, stored);
  // Read after hashing, so an unchanged job doesn't look changed: what's read from it is the same as when it was saved.
  // The hash covers every board field, so a change to one that isn't kept still saves the job again. A job's cleaned
  // ad leaves out the paragraphs its employer (the one a Prosple role names, else the company) repeats across the ads
  // fetched now.
  const ads = new Map<string, JobRow[]>();
  for (const row of rows) {
    const employer = (row.company_name ?? name).trim().toLowerCase();
    if (!ads.has(employer)) ads.set(employer, []);
    ads.get(employer)!.push(row);
  }
  const repeated = new Map(
    [...ads.values()].flatMap((group) => {
      const paragraphs = repeatedParagraphs(group.map((row) => row.raw_data));
      return group.map((row) => [row, paragraphs] as const);
    }),
  );
  for (const row of changed)
    row.raw_data = storedRaw(withReadFacts(row.title, row.raw_data, { employmentType: row.employment_type, repeated: repeated.get(row) }));
  for (let start = 0; start < changed.length; start += settings.ingestSaveBatchSize) {
    if (start > 0 && settings.ingestSavePauseMs > 0) await sleep(settings.ingestSavePauseMs);
    const batch = changed.slice(start, start + settings.ingestSaveBatchSize);
    if (!(await upsertJobRows(batch).catch(errorMessage))) continue;
    // Retried one row at a time, so a bad row doesn't stop the rest of the batch saving.
    const rowErrors: string[] = [];
    for (const row of batch) {
      const rowError = await upsertJobRows([row]).catch(errorMessage);
      if (rowError) rowErrors.push(`job ${row.board_job_id} ("${row.title}"): ${rowError}`);
    }
    if (rowErrors.length > 0) errors.push(`${label}: saving jobs failed: ${rowErrors.join("; ")}`);
  }

  // Only the rows just saved are live (i.e. were fetched today). A listing with no open job while jobs are stored may
  // be the board's fault (an outage, a changed format): the jobs stay up and the night is noted (emptied_at), and
  // they're deleted when the next listing is empty too. company is as it was queued, so a retry the same night still
  // sees the night before's emptied_at.
  const liveIds = new Set(rows.map((row) => row.board_job_id));
  let deleteError: string | null = null;
  try {
    if (liveIds.size === 0 && stored.size > 0 && !company.emptied_at) {
      console.warn(`${label}: listed no open job, keeping its jobs until it lists none again`);
      deleteError = await updateCompany(company.id, { emptied_at: ingestedAt });
    } else if (liveIds.size === 0) {
      await deleteCompanyJobs(company.id);
    } else {
      if (company.emptied_at) deleteError = await updateCompany(company.id, { emptied_at: null });
      if (!deleteError) {
        const storedIds = [...(await loadStoredJobs(company.id)).keys()];
        await deleteCompanyJobsById(company.id, storedIds.filter((id) => !liveIds.has(id)));
      }
    }
  } catch (err) {
    deleteError = errorMessage(err);
  }
  if (deleteError) errors.push(`${label}: deleting closed jobs failed: ${deleteError}`);

  return errors;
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

const MAX_LIMITED_IN_A_ROW = 5;

export async function fillDescriptions(company: Company, board: DescriptionBoard, rows: JobRow[]): Promise<void> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const missing = rows.filter((row) => typeof row.raw_data.description !== "string");
  if (missing.length === 0) return;

  let fetched = 0;
  let limitedInARow = 0;
  const failures: string[] = [];
  for (const [i, row] of missing.entries()) {
    await sleep(settings.boardPageIntervalMs);
    const res = await fetchDescription(board, company.company_board_id, row.board_job_id);
    // A host still refusing after each request's own retries won't let the rest through tonight either, and each
    // refusal costs a minute of backoff: the sync would outlast its queue's expiry.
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
    // A job outside Australia, or with no link to apply through, isn't listed. (A job with no title never gets here:
    // every fetcher drops one, validJob.)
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
      // else when the board last updated it, else (BambooHR gives no dates) when first stored. Every job still listed is
      // kept, however old.
      posted_at: job.metadata.postedAt ?? storedJob?.postedAt ?? job.updatedAt ?? new Date(now).toISOString(),
    };
    if (seenKeys.has(row.duplicate_key)) continue;
    seenKeys.add(row.duplicate_key);
    rows.push(row);
  }
  return rows;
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
