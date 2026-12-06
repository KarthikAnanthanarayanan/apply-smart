import { supabase } from "../client.js";

// A version of the match model the nightly recalibration saved (match_models).
export interface MatchModelRow {
  version: number;
  trained_at: string;
  starting_point: number;
  weights: Record<string, number>;
}

// The newest saved version, or null when none is saved.
export async function loadNewestMatchModel(): Promise<MatchModelRow | null> {
  const { data, error } = await supabase
    .from("match_models")
    .select("version, trained_at, starting_point, weights")
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load the match model: ${error.message}`);
  return data as MatchModelRow | null;
}

// Saves a new version; one already saved with that number is an error, so two runs can't both save it.
export async function saveMatchModel(model: MatchModelRow): Promise<void> {
  const { error } = await supabase.from("match_models").insert(model);
  if (error) throw new Error(`Could not save match model version ${model.version}: ${error.message}`);
}
