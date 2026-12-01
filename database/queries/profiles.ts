import { supabase } from "../client.js";

const PAGE_SIZE = 1_000;

// resumes.user_id references profiles, so create profile first. A new profile's user is active from now.
export async function createProfileIfMissing(userId: string): Promise<void> {
  const { error } = await supabase
    .from("profiles")
    .upsert(
      { id: userId, last_active_at: new Date().toISOString() },
      { onConflict: "id", ignoreDuplicates: true },
    );
  if (error) throw new Error(`Could not create profile: ${error.message}`);
}

// Marks the user active now, unless they already were within the last day (see touch_last_active).
export async function touchLastActive(userId: string): Promise<void> {
  const { error } = await supabase.rpc("touch_last_active", { p_user_id: userId });
  if (error) throw new Error(`Could not record activity: ${error.message}`);
}

export async function loadProfile(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("profiles")
    .select("wanted_roles, city, state, level")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not load profile: ${error.message}`);
  return data;
}

export async function loadMatchedFields(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("profiles")
    .select("wanted_roles, state, level")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not load profile: ${error.message}`);
  return data;
}

export async function saveProfile(
  userId: string,
  profile: Record<string, unknown>,
): Promise<void> {
  const { error } = await supabase
    .from("profiles")
    .upsert({ id: userId, ...profile }, { onConflict: "id" });
  if (error) throw new Error(`Could not save profile: ${error.message}`);
}

// Users with a confirmed profile and a parsed resume, with when each last used the API.
export async function loadScorableUsers(): Promise<{ id: string; last_active_at: string | null }[]> {
  const users: { id: string; last_active_at: string | null }[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, last_active_at, resumes!inner(id)")
      .neq("wanted_roles", "{}")
      .not("state", "is", null)
      .not("level", "is", null)
      .eq("resumes.parse_status", "ready")
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error)
      throw new Error(`Could not load profiles to score: ${error.message}`);
    users.push(
      ...data.map((row) => ({
        id: row.id as string,
        last_active_at: row.last_active_at as string | null,
      })),
    );
    if (data.length < PAGE_SIZE) break;
  }
  return users;
}
