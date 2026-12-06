import { supabase } from "../client.js";

// What users do with the jobs they're shown, kept on their job_matches row (migration 0105) to retrain the match model
// on: the best place it reached in Yours, sessions seen, and when (feedback_at). Whether they applied is applied_at.

// The jobs the user saw in a session: each in the top 20 of their Yours list counts one more sighting at its place.
// The number recorded.
export async function recordJobsSeen(userId: string, jobIds: string[]): Promise<number> {
  const { data, error } = await supabase.rpc("record_jobs_seen", { p_user_id: userId, p_jobs: jobIds });
  if (error) throw new Error(`Could not record the jobs seen: ${error.message}`);
  return Number(data);
}

// The user applied to the job: records the best place it reached in Yours.
export async function recordApply(userId: string, jobId: string): Promise<void> {
  const { error } = await supabase.rpc("record_apply", { p_user_id: userId, p_job_id: jobId });
  if (error) throw new Error(`Could not record the apply: ${error.message}`);
}

// Forgets the feedback not updated since before: a row held only for it is deleted, any other loses it. The number of
// rows forgotten.
export async function deleteFeedbackBefore(before: string): Promise<number> {
  const deleted = await supabase
    .from("job_matches")
    .delete({ count: "exact" })
    .lt("feedback_at", before)
    .is("match_score", null)
    .is("applied_at", null);
  if (deleted.error) throw new Error(`Could not delete old feedback: ${deleted.error.message}`);
  const cleared = await supabase
    .from("job_matches")
    .update({ best_pos: null, seen_count: 0, feedback_at: null }, { count: "exact" })
    .lt("feedback_at", before);
  if (cleared.error) throw new Error(`Could not delete old feedback: ${cleared.error.message}`);
  return (deleted.count ?? 0) + (cleared.count ?? 0);
}
