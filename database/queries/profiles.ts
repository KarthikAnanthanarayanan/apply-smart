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

export async function loadProfile(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("profiles")
    .select("wanted_roles, level, education, experience, projects")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not load profile: ${error.message}`);
  return data;
}

// The profile with the hash of the text its embedding was made from, and whether its last scoring run finished.
export async function loadProfileForScoring(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("profiles")
    .select("wanted_roles, level, education, experience, projects, profile_hash, last_scoring_ok")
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

// How many jobs the user's scoring run grades, saved as it starts.
export async function saveShortlistSize(userId: string, size: number): Promise<void> {
  const { error } = await supabase.from("profiles").update({ shortlist_size: size }).eq("id", userId);
  if (error) throw new Error(`Could not save the shortlist size: ${error.message}`);
}

// How many jobs the user's current or last scoring run grades: 0 before their first.
export async function loadShortlistSize(userId: string): Promise<number> {
  const { data, error } = await supabase.from("profiles").select("shortlist_size").eq("id", userId).maybeSingle();
  if (error) throw new Error(`Could not load the shortlist size: ${error.message}`);
  return (data?.shortlist_size as number | null) ?? 0;
}

export async function saveProfile(userId: string, profile: Record<string, unknown>): Promise<void> {
  const { error } = await supabase
    .from("profiles")
    .upsert({ id: userId, ...profile, last_active_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) throw new Error(`Could not save profile: ${error.message}`);
}

// Whether the user's last scoring run finished without errors.
export async function recordScoringOutcome(userId: string, ok: boolean): Promise<void> {
  const { error } = await supabase.from("profiles").update({ last_scoring_ok: ok }).eq("id", userId);
  if (error) throw new Error(`Could not record the scoring outcome: ${error.message}`);
}

// Users with a confirmed profile, with when each last used the API. Scoring reads the profile's details, so a profile
// filled in without a resume is scored too.
export async function loadScorableUsers(): Promise<{ id: string; last_active_at: string | null }[]> {
  const rows = await allPages("profiles to score", (from, to) =>
    supabase.from("profiles").select("id, last_active_at").neq("wanted_roles", "{}").not("level", "is", null).order("id").range(from, to),
  );
  return rows.map((row) => ({ id: row.id as string, last_active_at: row.last_active_at as string | null }));
}
