import { supabase } from "../../../../database/queries/client.js";
import {
  getSetting,
  LAST_HEALTH_REPORT,
  setSetting,
} from "../../../../database/queries/settings.js";
import type { JobBoard } from "../../services/ats/index.js";
import { MAX_JOB_AGE_DAYS } from "../ingest/ingestJobs.js";
import { SYNC_JOBS_QUEUES } from "../queues.js";
import { DAY_MS, daysBefore } from "../../time.js";

const NO_AU_JOBS_DAYS = 30; // a company listing no Australian job for this long is deleted
const MAX_FAILED_NIGHTS = 7; // a company whose fetch failed this many nights in a row is deleted
const TOTAL_DROP_WARNING = 0.25; // warn when the total falls by more than this since the last report
// Ingestion deletes a company's jobs once they're past MAX_JOB_AGE_DAYS on its board, so expiry here is for companies
// that couldn't be fetched. It waits a day longer: a job ingested at exactly the limit ("Posted 20 Days Ago") would
// otherwise be deleted an hour later, then fetched and saved again the next night.
const EXPIRY_GRACE_DAYS = 1;
const UNMATCHED_TITLE_DAYS = 30; // an unmatched title not tried for this long is forgotten

const BOARDS = Object.keys(SYNC_JOBS_QUEUES) as JobBoard[];

interface DeletedCompany {
  job_board: JobBoard;
  company_board_id: string;
}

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
  const noAustralianJobs = await deleteCompanies(
    supabase.from("companies").delete().lt("last_au_job_at", cutoff),
  );

  // delete companies that has failed 7 times in a row
  const failingFetches = await deleteCompanies(
    supabase
      .from("companies")
      .delete()
      .gte("fetch_failures", MAX_FAILED_NIGHTS),
  );
  logDeleted(
    `no Australian jobs for ${NO_AU_JOBS_DAYS}+ days`,
    noAustralianJobs,
  );
  logDeleted(
    `fetch failed ${MAX_FAILED_NIGHTS} nights in a row`,
    failingFetches,
  );

  // Delete jobs over 20 days old.
  const expiredJobs = await deleteExpiredJobs();
  console.log(
    `Deleted ${expiredJobs} jobs not updated in ${MAX_JOB_AGE_DAYS + EXPIRY_GRACE_DAYS}+ days`,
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

async function deleteCompanies(
  query: ReturnType<ReturnType<typeof supabase.from>["delete"]>,
): Promise<DeletedCompany[]> {
  const { data, error } = await query.select("job_board, company_board_id");
  if (error) throw new Error(`Could not delete companies: ${error.message}`);
  return data as DeletedCompany[];
}

// Jobs last updated before this are deleted.
export function expiryCutoff(now: number): string {
  // To the day, like ingestion's own limit, so a job it kept is never past this an hour later.
  return new Date(Math.floor(daysBefore(now, MAX_JOB_AGE_DAYS + EXPIRY_GRACE_DAYS) / DAY_MS) * DAY_MS).toISOString();
}

async function deleteExpiredJobs(): Promise<number> {
  const cutoff = expiryCutoff(Date.now());
  const { count: deleted, error } = await supabase
    .from("jobs")
    .delete({ count: "exact" })
    .lt("last_updated", cutoff);
  if (error) throw new Error(`Could not delete expired jobs: ${error.message}`);
  return deleted ?? 0;
}

async function deleteStaleUnmatchedTitles(): Promise<number> {
  const cutoff = new Date(
    daysBefore(Date.now(), UNMATCHED_TITLE_DAYS),
  ).toISOString();
  const { count: deleted, error } = await supabase
    .from("unmatched_titles")
    .delete({ count: "exact" })
    .lt("last_tried", cutoff);
  if (error)
    throw new Error(`Could not delete stale unmatched titles: ${error.message}`);
  return deleted ?? 0;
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
    perBoard[board] = await count(
      supabase
        .from("jobs")
        .select("id, companies!inner(job_board)", {
          count: "exact",
          head: true,
        })
        .eq("companies.job_board", board),
    );
    companiesPerBoard[board] = await count(
      supabase
        .from("companies")
        .select("id", { count: "exact", head: true })
        .eq("job_board", board),
    );
  }
  const total = await count(
    supabase.from("jobs").select("id", { count: "exact", head: true }),
  );
  const linked = await count(
    supabase.from("jobs").select("id, job_standard_titles!inner(job_id)", {
      count: "exact",
      head: true,
    }),
  );
  const failedCompanies = await count(
    supabase
      .from("companies")
      .select("id", { count: "exact", head: true })
      .gt("fetch_failures", 0),
  );

  let addedSinceLast: number | null = null;
  let removedSinceLast: number | null = null;
  if (last) {
    addedSinceLast = await count(
      supabase
        .from("jobs")
        .select("id", { count: "exact", head: true })
        .gte("created_at", last.takenAt),
    );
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

async function count(
  query: PromiseLike<{
    count: number | null;
    error: { message: string } | null;
  }>,
): Promise<number> {
  const { count: n, error } = await query;
  if (error) throw new Error(`Health report count failed: ${error.message}`);
  return n ?? 0;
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
