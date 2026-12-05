import {
  deleteCompaniesFailingFetches,
  deleteCompaniesWithoutJobsSince,
  loadFlaggableCompanies,
  renameCompany,
  setIntermediary,
  type DeletedCompany,
  type FlaggableCompany,
} from "../../../database/queries/companies.js";
import { deleteFeedbackBefore } from "../../../database/queries/feedback.js";
import { deleteUnneededResumeFiles } from "../../../database/queries/resumes.js";
import { normaliseCompanyName } from "../jobs/companyNames.js";
import { isIntermediary } from "../jobs/intermediaries.js";
import { deleteCrossBoardCopies } from "./crossBoardCopies.js";
import { daysBefore } from "../shared/time.js";

const NO_AU_JOBS_DAYS = 30; // a company listing no Australian job for this long is deleted
// A company whose fetch failed this many nights in a row is deleted with its jobs. Until then its jobs are kept,
// however old: ingestion keeps every job a board still lists.
const MAX_FAILED_NIGHTS = 7;
const FEEDBACK_DAYS = 90; // a user_job_feedback row not updated for this long is deleted

// clean the db after the ingestion and right before the analysis (to save costs)
export async function cleanseData(): Promise<void> {
  // delete companies with last job 30 days agao
  const cutoff = new Date(daysBefore(Date.now(), NO_AU_JOBS_DAYS)).toISOString();
  const noAustralianJobs = await deleteCompaniesWithoutJobsSince(cutoff);

  // delete companies that has failed 7 times in a row
  const failingFetches = await deleteCompaniesFailingFetches(MAX_FAILED_NIGHTS);
  logDeleted(`no Australian jobs for ${NO_AU_JOBS_DAYS}+ days`, noAustralianJobs);
  logDeleted(`fetch failed ${MAX_FAILED_NIGHTS} nights in a row`, failingFetches);

  const renamed = await normaliseCompanyNames();
  console.log(`Renamed ${renamed.length} companies without their legal form${renamed.length > 0 ? `: ${renamed.join(", ")}` : ""}`);

  const { flagged, unflagged } = await flagIntermediaries();
  console.log(`Flagged ${flagged} companies as agencies or aggregators, unflagged ${unflagged}`);

  const forgotten = await forgetOldFeedback();
  console.log(`Deleted ${forgotten} feedback rows not updated in ${FEEDBACK_DAYS} days`);

  const files = await deleteUnneededResumeFiles();
  console.log(`Deleted ${files} resume files no parse is waiting for`);

  const copies = await deleteCrossBoardCopies();
  const shown = copies
    .slice(0, 20)
    .map((copy) => `"${copy.title}" (${copy.employer}): kept ${copy.kept_board}'s, deleted ${copy.deleted_board}'s`);
  console.log(
    `Deleted ${copies.length} copies of jobs their employer lists on another board${shown.length > 0 ? `: ${shown.join("; ")}` : ""}`,
  );
}

// Deletes what users did with jobs (user_job_feedback) when it hasn't changed in FEEDBACK_DAYS: retraining reads only
// the recent past, and nothing is kept longer than it's useful. The number deleted.
export async function forgetOldFeedback(now = Date.now(), deleteBefore = deleteFeedbackBefore): Promise<number> {
  return deleteBefore(new Date(daysBefore(now, FEEDBACK_DAYS)).toISOString());
}

// Gives every company its name without a legal form or bracketed region (normaliseCompanyName), with its jobs. Ingest
// does the same for a company as it syncs; this reaches every company at once. The names it changed, as "old -> new".
export async function normaliseCompanyNames(
  deps: {
    load: () => Promise<FlaggableCompany[]>;
    rename: (id: string, name: string) => Promise<string | null>;
  } = { load: loadFlaggableCompanies, rename: renameCompany },
): Promise<string[]> {
  const renamed: string[] = [];
  for (const company of await deps.load()) {
    const name = normaliseCompanyName(company.name);
    if (name === company.name) continue;
    const error = await deps.rename(company.id, name);
    if (error) console.warn(`Renaming "${company.name}" to "${name}" failed: ${error}`);
    else renamed.push(`${company.name} -> ${name}`);
  }
  return renamed;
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
