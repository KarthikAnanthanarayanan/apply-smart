import { supabase } from "../../../database/client.js";
import { errorMessage } from "../shared/errors.js";
import { FEATURES, MATCH_FORMULA, MODEL, type MatchFormula, type Weights } from "./matchFormula.js";

// The match model scoring uses: the newest version the nightly recalibration saved (match_models), when it's newer
// than matchFormula.ts's MODEL and has a weight for exactly its signals; MODEL otherwise. A scoring run reads it once,
// so every job in a run is graded by one version.
interface ModelInUse {
  version: number;
  trainedAt: Date;
  formula: MatchFormula;
}

// A version of the match model the nightly recalibration saved (match_models).
export interface MatchModelRow {
  version: number;
  trained_at: string;
  starting_point: number;
  weights: Record<string, number>;
}

export const CODE_MODEL: ModelInUse = {
  version: MODEL.version,
  trainedAt: new Date(`${MODEL.trained}T00:00:00Z`),
  formula: MATCH_FORMULA,
};

// The model a saved row gives, or MODEL when the row is missing, no newer, or doesn't cover every signal (a signal
// added to the code since it was saved, or one taken away) with a number.
export function modelFrom(row: MatchModelRow | null): ModelInUse {
  if (!row || row.version <= MODEL.version) return CODE_MODEL;
  const names = Object.keys(row.weights ?? {});
  const covers =
    names.length === FEATURES.length &&
    FEATURES.every((feature) => Number.isFinite(row.weights[feature])) &&
    Number.isFinite(row.starting_point);
  if (!covers) {
    console.error(
      `Match model version ${row.version} doesn't have a weight for exactly the signals scored: using version ${MODEL.version}`,
    );
    return CODE_MODEL;
  }
  const weights = Object.fromEntries(FEATURES.map((feature) => [feature, row.weights[feature]!])) as Weights;
  return {
    version: row.version,
    trainedAt: new Date(row.trained_at),
    formula: { ...MATCH_FORMULA, startingPoint: row.starting_point, weights },
  };
}

// The model in use now: the newest saved version's; MODEL when none is saved or it can't be read.
export async function modelInUse(): Promise<ModelInUse> {
  try {
    const { data, error } = await supabase
      .from("match_models")
      .select("version, trained_at, starting_point, weights")
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`Could not load the match model: ${error.message}`);
    return modelFrom(data as MatchModelRow | null);
  } catch (err) {
    console.error(`Reading the match model failed, using version ${MODEL.version}: ${errorMessage(err)}`);
    return CODE_MODEL;
  }
}
