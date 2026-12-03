import {
  deleteCompaniesFailingFetches,
  deleteCompaniesWithoutJobsSince,
  loadFlaggableCompanies,
  setIntermediary,
  type DeletedCompany,
  type FlaggableCompany,
} from "../../../database/queries/companies.js";
import { isIntermediary } from "../jobs/intermediaries.js";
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
  const cutoff = new Date(daysBefore(Date.now(), NO_AU_JOBS_DAYS)).toISOString();
  const noAustralianJobs = await deleteCompaniesWithoutJobsSince(cutoff);

  // delete companies that has failed 7 times in a row
  const failingFetches = await deleteCompaniesFailingFetches(MAX_FAILED_NIGHTS);
  logDeleted(`no Australian jobs for ${NO_AU_JOBS_DAYS}+ days`, noAustralianJobs);
  logDeleted(`fetch failed ${MAX_FAILED_NIGHTS} nights in a row`, failingFetches);

  const { flagged, unflagged } = await flagIntermediaries();
  console.log(`Flagged ${flagged} companies as agencies or aggregators, unflagged ${unflagged}`);

  const staleUnmatchedTitles = await forgetUnmatchedBefore(new Date(daysBefore(Date.now(), UNMATCHED_TITLE_DAYS)).toISOString());
  console.log(`Forgot ${staleUnmatchedTitles} unmatched titles last tried ${UNMATCHED_TITLE_DAYS}+ days ago`);
}

// Brings each company's intermediary flag in line with its current name, which a sync may have changed.
export async function flagIntermediaries(
  deps: {
    load: () => Promise<FlaggableCompany[]>;
    set: (ids: string[], intermediary: boolean) => Promise<void>;
  } = { load: loadFlaggableCompanies, set: setIntermediary },
): Promise<{ flagged: number; unflagged: number }> {
  const companies = await deps.load();
  const flag = companies.filter((c) => !c.intermediary && isIntermediary(c.name)).map((c) => c.id);
  const unflag = companies.filter((c) => c.intermediary && !isIntermediary(c.name)).map((c) => c.id);
  if (flag.length > 0) await deps.set(flag, true);
  if (unflag.length > 0) await deps.set(unflag, false);
  return { flagged: flag.length, unflagged: unflag.length };
}

function logDeleted(reason: string, companies: DeletedCompany[]): void {
  const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`);
  console.log(`Deleted ${companies.length} companies, ${reason}${names.length > 0 ? `: ${names.join(", ")}` : ""}`);
}
