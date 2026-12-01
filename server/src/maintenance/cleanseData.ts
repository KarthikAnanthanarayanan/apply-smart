import {
  deleteCompaniesFailingFetches,
  deleteCompaniesWithoutJobsSince,
  type DeletedCompany,
} from "../../../database/queries/companies.js";
import { deleteClosedJobs, deleteJobsOfFailingCompaniesUpdatedBefore } from "../../../database/queries/jobs.js";
import { forgetUnmatchedBefore } from "../../../database/queries/titles.js";
import { MAX_JOB_AGE_DAYS } from "../jobs/ingest/ingestJobs.js";
import { DAY_MS, daysBefore } from "../shared/time.js";

const NO_AU_JOBS_DAYS = 30; // a company listing no Australian job for this long is deleted
const MAX_FAILED_NIGHTS = 7; // a company whose fetch failed this many nights in a row is deleted
// Ingestion deletes a company's jobs once they're past MAX_JOB_AGE_DAYS on its board, so expiry here is for companies
// that couldn't be fetched. It waits a day longer: a job ingested at exactly the limit ("Posted 20 Days Ago") would
// otherwise be deleted an hour later, then fetched and saved again the next night.
const EXPIRY_GRACE_DAYS = 1;
const UNMATCHED_TITLE_DAYS = 30; // an unmatched title not tried for this long is forgotten

interface CleanseResult {
  noAustralianJobs: DeletedCompany[];
  failingFetches: DeletedCompany[];
  expiredJobs: number;
  closedJobs: number;
  staleUnmatchedTitles: number;
}

// clean the db after the ingestion and right before the analysis (to save costs)
export async function cleanseData(): Promise<CleanseResult> {
  // delete companies with last job 30 days agao
  const cutoff = new Date(
    daysBefore(Date.now(), NO_AU_JOBS_DAYS),
  ).toISOString();
  const noAustralianJobs = await deleteCompaniesWithoutJobsSince(cutoff);

  // delete companies that has failed 7 times in a row
  const failingFetches = await deleteCompaniesFailingFetches(MAX_FAILED_NIGHTS);
  logDeleted(
    `no Australian jobs for ${NO_AU_JOBS_DAYS}+ days`,
    noAustralianJobs,
  );
  logDeleted(
    `fetch failed ${MAX_FAILED_NIGHTS} nights in a row`,
    failingFetches,
  );

  // Delete the jobs of companies that couldn't be fetched once they're past the age limit.
  const expiredJobs = await deleteExpiredJobs();
  console.log(
    `Deleted ${expiredJobs} jobs of companies that failed their last fetch, not updated in ${MAX_JOB_AGE_DAYS + EXPIRY_GRACE_DAYS}+ days`,
  );

  const closedJobs = await deleteClosedJobs();
  console.log(`Deleted ${closedJobs} jobs no board lists any more`);

  const staleUnmatchedTitles = await deleteStaleUnmatchedTitles();
  console.log(
    `Forgot ${staleUnmatchedTitles} unmatched titles last tried ${UNMATCHED_TITLE_DAYS}+ days ago`,
  );
  return {
    noAustralianJobs,
    failingFetches,
    expiredJobs,
    closedJobs,
    staleUnmatchedTitles,
  };
}

// Jobs last updated before this are deleted.
export function expiryCutoff(now: number): string {
  // To the day, like ingestion's own limit, so a job it kept is never past this an hour later.
  return new Date(Math.floor(daysBefore(now, MAX_JOB_AGE_DAYS + EXPIRY_GRACE_DAYS) / DAY_MS) * DAY_MS).toISOString();
}

async function deleteExpiredJobs(): Promise<number> {
  return deleteJobsOfFailingCompaniesUpdatedBefore(expiryCutoff(Date.now()));
}

async function deleteStaleUnmatchedTitles(): Promise<number> {
  const cutoff = new Date(
    daysBefore(Date.now(), UNMATCHED_TITLE_DAYS),
  ).toISOString();
  return forgetUnmatchedBefore(cutoff);
}

function logDeleted(reason: string, companies: DeletedCompany[]): void {
  const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`);
  console.log(
    `Deleted ${companies.length} companies, ${reason}${names.length > 0 ? `: ${names.join(", ")}` : ""}`,
  );
}
