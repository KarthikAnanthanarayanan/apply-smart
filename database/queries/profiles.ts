import { supabase } from "../client.js";
import { allPages } from "./pages.js";

// resumes.user_id references profiles, so create profile first. A new profile's user is active from now.
export async function createProfileIfMissing(userId: string): Promise<void> {
  const { error } = await supabase
    .from("profiles")
    .upsert({ id: userId, last_active_at: new Date().toISOString() }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(`Could not create profile: ${error.message}`);
}

// Marks the user active now, unless they already were within the last day (see touch_last_active).
export async function touchLastActive(userId: string): Promise<void> {
  const { error } = await supabase.rpc("touch_last_active", { p_user_id: userId });
  if (error) throw new Error(`Could not record activity: ${error.message}`);
}

// The user's roles: wanted_roles, in the order the user gave them, and role_summaries, each role's summary (null while
// it isn't worked out).
const ROLES = "wanted_roles, role_summaries";

export async function loadProfile(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("profiles")
    .select(`level, education, experience, projects, ${ROLES}`)
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not load profile: ${error.message}`);
  return data;
}

// The profile with the hash of the text its embedding was made from.
export async function loadProfileForScoring(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("profiles")
    .select(`level, education, experience, projects, profile_hash, ${ROLES}`)
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not load profile: ${error.message}`);
  return data;
}

// Saves the profile's embedding with the hash of the text it was made from.
export async function saveProfileEmbedding(userId: string, embedding: string, hash: string): Promise<void> {
  const { error } = await supabase.from("profiles").update({ profile_embedding: embedding, profile_hash: hash }).eq("id", userId);
  if (error) throw new Error(`Could not save the profile's embedding: ${error.message}`);
}

// Saves the profile's level and details. The user's roles are saved with their summaries by
// server/src/matching/userRoles.ts.
export async function saveProfile(
  userId: string,
  profile: { level: string; education?: unknown[]; experience?: unknown[]; projects?: unknown[] },
): Promise<void> {
  const { level, education, experience, projects } = profile;
  const { error } = await supabase
    .from("profiles")
    .upsert({ id: userId, level, education, experience, projects, last_active_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) throw new Error(`Could not save profile: ${error.message}`);
}

// Users with a confirmed profile (a level and a role), with when each last used the API. Scoring reads the profile's
// details, so a profile filled in without a resume is scored too.
export async function loadScorableUsers(): Promise<{ id: string; last_active_at: string | null }[]> {
  const rows = await allPages("profiles to score", (from, to) =>
    supabase.from("profiles").select("id, last_active_at").not("level", "is", null).neq("wanted_roles", "{}").order("id").range(from, to),
  );
  return rows.map((row) => ({ id: row.id as string, last_active_at: row.last_active_at as string | null }));
}
