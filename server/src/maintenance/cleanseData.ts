import { deleteCompaniesFailingFetches, type DeletedCompany } from "../../../database/queries/companies.js";
import { deleteFeedbackBefore } from "../../../database/queries/feedback.js";
import { daysBefore } from "../shared/time.js";

// A company whose fetch failed this many nights in a row is deleted with its jobs. Until then its jobs are kept,
// however old: ingestion keeps every job a board still lists.
const MAX_FAILED_NIGHTS = 3;
const FEEDBACK_DAYS = 90; // feedback not updated for this long is forgotten

// The last step of the nightly chain: deletes stale and bad data, both deletes at once.
export async function cleanseData(): Promise<void> {
  const [companies, feedback] = await Promise.all([deleteFailingCompanies(), forgetOldFeedback()]);
  const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`).join(", ");
  console.log(`Deleted ${companies.length} companies whose fetch failed ${MAX_FAILED_NIGHTS} nights in a row${names ? `: ${names}` : ""}`);
  console.log(`Deleted ${feedback} feedback rows not updated in ${FEEDBACK_DAYS} days`);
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
