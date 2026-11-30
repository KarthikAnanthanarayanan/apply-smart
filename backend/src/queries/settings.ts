import { supabase } from "./client.js";

// The worker's small state kept between runs, in the settings table.
export const LAST_CC_INDEX = "last_common_crawl_index"; // "CC-MAIN-2026-44", the newest snapshot discovery searched
export const LAST_HEALTH_REPORT = "last_health_report"; // the counts the next health report compares against

export async function getSetting<T>(key: string): Promise<T | null> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error(`Could not read setting ${key}: ${error.message}`);
  return data ? (data.value as T) : null;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  const { error } = await supabase
    .from("settings")
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) throw new Error(`Could not save setting ${key}: ${error.message}`);
}
