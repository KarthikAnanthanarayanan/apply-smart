import { supabase } from "../client.js";

// Whether weekly discovery has already finished searching this Common Crawl snapshot (crawl_runs).
export async function crawlSearched(indexId: string): Promise<boolean> {
  const { data, error } = await supabase.from("crawl_runs").select("index_id").eq("index_id", indexId).maybeSingle();
  if (error) throw new Error(`Could not load crawl run ${indexId}: ${error.message}`);
  return data !== null;
}

// Records a finished search of a snapshot, keeping the first record when one is already saved.
export async function saveCrawlRun(run: { index_id: string; discovered: number; inserted: number }): Promise<void> {
  const { error } = await supabase.from("crawl_runs").upsert(run, { onConflict: "index_id", ignoreDuplicates: true });
  if (error) throw new Error(`Could not save crawl run ${run.index_id}: ${error.message}`);
}
