import { supabase } from "../client.js";

export interface CachedScore {
  scoring_key: string;
  score: number;
  matches: string[];
  checks: string[];
}

const KEYS_PER_QUERY = 100; // keeps the request's filter short

// The user's cached scores for these scoring keys, under this profile hash and prompt version.
export async function loadCachedScores(
  userId: string,
  profileHash: string,
  promptVersion: number,
  keys: string[],
): Promise<Map<string, CachedScore>> {
  const cached = new Map<string, CachedScore>();
  for (let start = 0; start < keys.length; start += KEYS_PER_QUERY) {
    const { data, error } = await supabase
      .from("scoring_cache")
      .select("scoring_key, score, matches, checks")
      .eq("user_id", userId)
      .eq("profile_hash", profileHash)
      .eq("prompt_version", promptVersion)
      .in("scoring_key", keys.slice(start, start + KEYS_PER_QUERY));
    if (error) throw new Error(`Could not load cached scores: ${error.message}`);
    for (const row of data as CachedScore[]) cached.set(row.scoring_key, row);
  }
  return cached;
}

// The error's message, or null when they saved.
export async function saveCachedScores(
  rows: (CachedScore & { user_id: string; profile_hash: string; prompt_version: number })[],
): Promise<string | null> {
  if (rows.length === 0) return null;
  const { error } = await supabase
    .from("scoring_cache")
    .upsert(rows, { onConflict: "user_id,profile_hash,scoring_key,prompt_version" });
  return error ? error.message : null;
}
