import { supabase } from "../client.js";

export const LAST_CC_INDEX = "last_common_crawl_index"; // newest snapshot
export const MATCH_FORMULA = "match_formula"; // weights of the formula matches are graded by, over its defaults

// Gets latest setting
export async function getSetting<T>(key: string): Promise<T | null> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error(`Could not read setting ${key}: ${error.message}`);
  return data ? (data.value as T) : null;
}

// Sets the latest snapshot
export async function setSetting(key: string, value: unknown): Promise<void> {
  const { error } = await supabase.from("settings").upsert({ key, value }, { onConflict: "key" });
  if (error) throw new Error(`Could not save setting ${key}: ${error.message}`);
}
