import { supabase } from "../client.js";

// What users do with the jobs they're shown (user_job_feedback, migration 0093), which retraining reads
// (npm run calibrate -- --with-feedback). One row per user and job, updated in place.

export type Outcome = 1 | -1; // applied and kept; taken back (Undo or Move back)

// The jobs the user saw in a session: each in the top 20 of their Yours list counts one more sighting at its place.
// The number recorded.
export async function recordJobsSeen(userId: string, jobIds: string[]): Promise<number> {
  const { data, error } = await supabase.rpc("record_jobs_seen", { p_user_id: userId, p_jobs: jobIds });
  if (error) throw new Error(`Could not record the jobs seen: ${error.message}`);
  return Number(data);
}

// The user applied to the job (1) or took it back (-1).
export async function recordJobOutcome(userId: string, jobId: string, outcome: Outcome): Promise<void> {
  const { error } = await supabase.rpc("record_job_outcome", { p_user_id: userId, p_job_id: jobId, p_outcome: outcome });
  if (error) throw new Error(`Could not record the outcome: ${error.message}`);
}

// Deletes the rows not updated since before; the number deleted.
export async function deleteFeedbackBefore(before: string): Promise<number> {
  const { count, error } = await supabase.from("user_job_feedback").delete({ count: "exact" }).lt("updated_at", before);
  if (error) throw new Error(`Could not delete old feedback: ${error.message}`);
  return count ?? 0;
}
