import { supabase } from "../client.js";

// resumes.user_id references profiles, so create profile first.
export async function createProfileIfMissing(userId: string): Promise<void> {
  const { error } = await supabase.from("profiles").upsert({ id: userId }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(`Could not create profile: ${error.message}`);
}

// Whether a confirmed user's matches are out of date (see matches_stale): false without a confirmed profile.
export async function matchesStale(userId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("matches_stale", { p_user_id: userId });
  if (error) throw new Error(`Could not check whether the matches are stale: ${error.message}`);
  return data === true;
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
  const { error } = await supabase.from("profiles").upsert({ id: userId, level, education, experience, projects }, { onConflict: "id" });
  if (error) throw new Error(`Could not save profile: ${error.message}`);
}
