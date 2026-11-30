import { supabase } from "./client.js";

export const LAST_CC_INDEX = "last_common_crawl_index"; // newest snapshot
export const LAST_HEALTH_REPORT = "last_health_report"; // a health report of what was cleaned: { "jobs": 5479, ...}
// When similarity first linked a title. From then on title_synonyms mixes its links with Gemini's, so titles:tune refuses to run.
export const SIMILARITY_LINKED_AT = "similarity_linked_at";

// Gets latest setting
export async function getSetting<T>(key: string): Promise<T | null> {
  const { data, error } = await supabase
    .from("settings")
    .select("value")
    .eq("key", key)
    .maybeSingle();
  if (error) throw new Error(`Could not read setting ${key}: ${error.message}`);
  return data ? (data.value as T) : null;
}

// Sets the latest snapshot
export async function setSetting(key: string, value: unknown): Promise<void> {
  const { error } = await supabase
    .from("settings")
    .upsert(
      { key, value, updated_at: new Date().toISOString() },
      { onConflict: "key" },
    );
  if (error) throw new Error(`Could not save setting ${key}: ${error.message}`);
}
