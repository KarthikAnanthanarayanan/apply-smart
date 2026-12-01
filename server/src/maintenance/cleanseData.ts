import {
  deleteCompaniesFailingFetches,
  deleteCompaniesWithoutJobsSince,
  type DeletedCompany,
} from "../../../database/queries/companies.js";
import { forgetUnmatchedBefore } from "../../../database/queries/titles.js";
import { daysBefore } from "../shared/time.js";

const NO_AU_JOBS_DAYS = 30; // a company listing no Australian job for this long is deleted
// A company whose fetch failed this many nights in a row is deleted with its jobs. Until then its jobs are kept,
// however old: ingestion keeps every job a board still lists.
const MAX_FAILED_NIGHTS = 7;
const UNMATCHED_TITLE_DAYS = 30; // an unmatched title not tried for this long is forgotten

// clean the db after the ingestion and right before the analysis (to save costs)
export async function cleanseData(): Promise<void> {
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

  const staleUnmatchedTitles = await forgetUnmatchedBefore(
    new Date(daysBefore(Date.now(), UNMATCHED_TITLE_DAYS)).toISOString(),
  );
  console.log(
    `Forgot ${staleUnmatchedTitles} unmatched titles last tried ${UNMATCHED_TITLE_DAYS}+ days ago`,
  );
}

function logDeleted(reason: string, companies: DeletedCompany[]): void {
  const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`);
  console.log(
    `Deleted ${companies.length} companies, ${reason}${names.length > 0 ? `: ${names.join(", ")}` : ""}`,
  );
}
