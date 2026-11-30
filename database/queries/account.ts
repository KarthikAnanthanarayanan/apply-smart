import { supabase } from "../client.js";

export async function deleteUserRows(userId: string): Promise<void> {
  for (const [table, column] of [
    ["job_matches", "user_id"],
    ["resumes", "user_id"],
    ["profiles", "id"],
  ] as const) {
    const { error } = await supabase.from(table).delete().eq(column, userId);
    if (error) throw new Error(`Could not delete ${table}: ${error.message}`);
  }
}

export async function deleteAuthUser(userId: string): Promise<void> {
  const { error } = await supabase.auth.admin.deleteUser(userId);
  if (error && error.status !== 404)
    throw new Error(`Could not delete the user: ${error.message}`);
}

export async function getAuthUser(token: string) {
  return supabase.auth.getUser(token);
}
