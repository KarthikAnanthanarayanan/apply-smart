import {
  deleteCompaniesFailingFetches,
  loadCompanyNames,
  renameCompany,
  type DeletedCompany,
  type NamedCompany,
} from "../../../database/queries/companies.js";
import { deleteFeedbackBefore } from "../../../database/queries/feedback.js";
import { deleteUnneededResumeFiles } from "../../../database/queries/resumes.js";
import { normaliseCompanyName } from "../jobs/companyNames.js";
import { daysBefore } from "../shared/time.js";

// A company whose fetch failed this many nights in a row is deleted with its jobs. Until then its jobs are kept,
// however old: ingestion keeps every job a board still lists.
const MAX_FAILED_NIGHTS = 3;
const FEEDBACK_DAYS = 90; // feedback not updated for this long is forgotten

// clean the db after the ingestion and right before the analysis (to save costs)
export async function cleanseData(): Promise<void> {
  logDeleted(`fetch failed ${MAX_FAILED_NIGHTS} nights in a row`, await deleteFailingCompanies());

  const renamed = await normaliseCompanyNames();
  console.log(`Renamed ${renamed.length} companies without their legal form${renamed.length > 0 ? `: ${renamed.join(", ")}` : ""}`);

  const forgotten = await forgetOldFeedback();
  console.log(`Deleted ${forgotten} feedback rows not updated in ${FEEDBACK_DAYS} days`);

  const files = await deleteUnneededResumeFiles();
  console.log(`Deleted ${files} resume files no parse is waiting for`);
}

// Deletes, with their jobs, the companies whose fetch failed MAX_FAILED_NIGHTS nights in a row.
export async function deleteFailingCompanies(deleteFailing = deleteCompaniesFailingFetches): Promise<DeletedCompany[]> {
  return deleteFailing(MAX_FAILED_NIGHTS);
}

// Forgets what users did with jobs (job_matches' feedback) when it hasn't changed in FEEDBACK_DAYS: retraining reads only
// the recent past, and nothing is kept longer than it's useful. The number deleted.
export async function forgetOldFeedback(now = Date.now(), deleteBefore = deleteFeedbackBefore): Promise<number> {
  return deleteBefore(new Date(daysBefore(now, FEEDBACK_DAYS)).toISOString());
}

// Gives every company its name without a legal form or bracketed region (normaliseCompanyName), with its jobs. Ingest
// does the same for a company as it syncs; this reaches every company at once. The names it changed, as "old -> new".
export async function normaliseCompanyNames(
  deps: {
    load: () => Promise<NamedCompany[]>;
    rename: (id: string, name: string) => Promise<string | null>;
  } = { load: loadCompanyNames, rename: renameCompany },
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

function logDeleted(reason: string, companies: DeletedCompany[]): void {
  const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`);
  console.log(`Deleted ${companies.length} companies, ${reason}${names.length > 0 ? `: ${names.join(", ")}` : ""}`);
}
