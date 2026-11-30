import {
  countCompaniesOnBoard,
  countFailedCompanies,
  deleteCompaniesFailingFetches,
  deleteCompaniesWithoutJobsSince,
  type DeletedCompany,
} from "../../../database/queries/companies.js";
import {
  countJobs,
  countJobsCreatedSince,
  countJobsOnBoard,
  countLinkedJobs,
  deleteJobsOfFailingCompaniesUpdatedBefore,
} from "../../../database/queries/jobs.js";
import { deleteUnmatchedTriedBefore } from "../../../database/queries/unmatchedTitles.js";
import {
  getSetting,
  LAST_HEALTH_REPORT,
  setSetting,
} from "../../../database/queries/settings.js";
import { JOB_BOARDS } from "../jobs/boards/http.js";
import { MAX_JOB_AGE_DAYS } from "../jobs/ingest/ingestJobs.js";
import { DAY_MS, daysBefore } from "../shared/time.js";

const NO_AU_JOBS_DAYS = 30; // a company listing no Australian job for this long is deleted
const MAX_FAILED_NIGHTS = 7; // a company whose fetch failed this many nights in a row is deleted
const TOTAL_DROP_WARNING = 0.25; // warn when the total falls by more than this since the last report
// Ingestion deletes a company's jobs once they're past MAX_JOB_AGE_DAYS on its board, so expiry here is for companies
// that couldn't be fetched. It waits a day longer: a job ingested at exactly the limit ("Posted 20 Days Ago") would
// otherwise be deleted an hour later, then fetched and saved again the next night.
const EXPIRY_GRACE_DAYS = 1;
const UNMATCHED_TITLE_DAYS = 30; // an unmatched title not tried for this long is forgotten

const BOARDS = JOB_BOARDS;

interface Snapshot {
  takenAt: string;
  total: number;
  perBoard: Record<string, number>;
}

interface HealthReport extends Snapshot {
  companiesPerBoard: Record<string, number>;
  addedSinceLast: number | null; // null on the first report
  removedSinceLast: number | null;
  lastReportAt: string | null;
  failedCompanies: number; // companies whose last fetch failed
  linked: number; // jobs linked to at least one standard title
  linkedShare: number;
  warnings: string[];
}

interface CleanseResult {
  noAustralianJobs: DeletedCompany[];
  failingFetches: DeletedCompany[];
  expiredJobs: number;
  staleUnmatchedTitles: number;
  report: HealthReport;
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

  const staleUnmatchedTitles = await deleteStaleUnmatchedTitles();
  console.log(
    `Deleted ${staleUnmatchedTitles} unmatched titles last tried ${UNMATCHED_TITLE_DAYS}+ days ago`,
  );

  // Helper function
  const report = await buildHealthReport();
  logHealthReport(report);
  await setSetting(LAST_HEALTH_REPORT, {
    takenAt: report.takenAt,
    total: report.total,
    perBoard: report.perBoard,
  } satisfies Snapshot);
  return {
    noAustralianJobs,
    failingFetches,
    expiredJobs,
    staleUnmatchedTitles,
    report,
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
  return deleteUnmatchedTriedBefore(cutoff);
}

function logDeleted(reason: string, companies: DeletedCompany[]): void {
  const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`);
  console.log(
    `Deleted ${companies.length} companies, ${reason}${names.length > 0 ? `: ${names.join(", ")}` : ""}`,
  );
}

async function buildHealthReport(): Promise<HealthReport> {
  const takenAt = new Date().toISOString();
  const last = await getSetting<Snapshot>(LAST_HEALTH_REPORT);

  const perBoard: Record<string, number> = {};
  const companiesPerBoard: Record<string, number> = {};
  for (const board of BOARDS) {
    perBoard[board] = await countJobsOnBoard(board);
    companiesPerBoard[board] = await countCompaniesOnBoard(board);
  }
  const total = await countJobs();
  const linked = await countLinkedJobs();
  const failedCompanies = await countFailedCompanies();

  let addedSinceLast: number | null = null;
  let removedSinceLast: number | null = null;
  if (last) {
    addedSinceLast = await countJobsCreatedSince(last.takenAt);
    removedSinceLast = last.total + addedSinceLast - total;
  }

  const warnings: string[] = [];
  for (const board of BOARDS) {
    if (perBoard[board] === 0)
      warnings.push(
        `${board} has 0 jobs (${companiesPerBoard[board]} companies)`,
      );
  }
  if (last && last.total > 0 && total < last.total * (1 - TOTAL_DROP_WARNING)) {
    const drop = Math.round((1 - total / last.total) * 100);
    warnings.push(
      `total jobs fell ${drop}% since the last report, from ${last.total} to ${total}`,
    );
  }

  return {
    takenAt,
    total,
    perBoard,
    companiesPerBoard,
    addedSinceLast,
    removedSinceLast,
    lastReportAt: last?.takenAt ?? null,
    failedCompanies,
    linked,
    linkedShare: total > 0 ? linked / total : 0,
    warnings,
  };
}

function logHealthReport(report: HealthReport): void {
  const boards = BOARDS.map(
    (board) =>
      `${board} ${report.perBoard[board]} (${report.companiesPerBoard[board]} companies)`,
  ).join(", ");
  const sinceLast = report.lastReportAt
    ? `${report.addedSinceLast} added and ${report.removedSinceLast} removed since ${report.lastReportAt}`
    : "no earlier report to compare with";
  console.log(
    `Health report: ${report.total} jobs; ${boards}; ${sinceLast}; ${report.failedCompanies} companies failed their last fetch; ` +
      `${report.linked}/${report.total} (${(report.linkedShare * 100).toFixed(1)}%) linked to a standard title`,
  );
  for (const warning of report.warnings) {
    console.warn(`\n!!!!!!!! HEALTH WARNING: ${warning} !!!!!!!!\n`);
  }
}
