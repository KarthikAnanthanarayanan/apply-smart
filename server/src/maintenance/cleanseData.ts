import { deleteCompaniesWithFetchFailures } from "../../../database/queries/companies.js";
import { deleteFeedbackBefore } from "../../../database/queries/feedback.js";
import { DAY_MS } from "../shared/time.js";

// A company whose fetch failed this many nights in a row is deleted with its jobs. Until then its jobs are kept,
// however old: ingestion keeps every job a board still lists.
const MAX_FETCH_FAILURES = 3;
// What users did with jobs (job_matches' feedback) is forgotten when it hasn't changed in this many days: retraining
// reads only the recent past, and nothing is kept longer than it's useful.
const FEEDBACK_DAYS = 90;

// The last step of the nightly chain: deletes stale and bad data, both deletes at once.
export async function cleanseData(): Promise<void> {
  const [companies, feedback] = await Promise.all([
    deleteCompaniesWithFetchFailures(MAX_FETCH_FAILURES),
    deleteFeedbackBefore(new Date(Date.now() - FEEDBACK_DAYS * DAY_MS).toISOString()),
  ]);
  const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`).join(", ");
  console.log(`Deleted ${companies.length} companies whose fetch failed ${MAX_FETCH_FAILURES} nights in a row${names ? `: ${names}` : ""}`);
  console.log(`Deleted ${feedback} feedback rows not updated in ${FEEDBACK_DAYS} days`);
}
