import { z } from "zod";
import type { FactCheck } from "./factChecks.js";

// How a match is graded, with no AI call: its fit is a weighted mix of how close the job's title is to the nearest of
// the user's titles and how close its ad is to their profile (cosine similarities of their embeddings), and its score is
// that fit placed between floor (0) and ceiling (100). The job's seniority then moves it: up levelFits when it's the
// user's level, down levelOneAbove or levelTwoAbove when it's one, or two or more, levels above it (job seniorities
// map to profile levels as factChecks' SENIORITY_LEVELS says; a job below their level or stating none isn't moved).
// Last, a hard requirement caps it: a credential they don't show at credentialCap, and a graduation window or
// citizenship they show they don't meet at windowCap or citizenshipCap. A job whose ad has no embedding yet is graded
// on its title alone.
export const DEFAULT_MATCH_FORMULA = {
  titleWeight: 0.6,
  profileWeight: 0.4,
  floor: 0.55,
  ceiling: 0.9,
  levelFits: 5,
  levelOneAbove: -10,
  levelTwoAbove: -25,
  credentialCap: 40,
  windowCap: 35,
  citizenshipCap: 35,
};
export type MatchFormula = typeof DEFAULT_MATCH_FORMULA;

const FormulaSchema = z
  .object({
    titleWeight: z.number().min(0),
    profileWeight: z.number().min(0),
    floor: z.number(),
    ceiling: z.number(),
    levelFits: z.number(),
    levelOneAbove: z.number(),
    levelTwoAbove: z.number(),
    credentialCap: z.number().min(0).max(100),
    windowCap: z.number().min(0).max(100),
    citizenshipCap: z.number().min(0).max(100),
  })
  .partial()
  .strict();

// The formula with the match_formula setting's values over the defaults. A setting that isn't a valid override is
// ignored, with a warning, so a typo in it never stops scoring.
export function readMatchFormula(setting: unknown): MatchFormula {
  if (setting === null || setting === undefined) return DEFAULT_MATCH_FORMULA;
  const parsed = FormulaSchema.safeParse(setting);
  const formula = parsed.success ? { ...DEFAULT_MATCH_FORMULA, ...parsed.data } : null;
  if (!formula || formula.ceiling <= formula.floor) {
    console.warn(`The match_formula setting isn't valid, so the default formula is used: ${JSON.stringify(setting)}`);
    return DEFAULT_MATCH_FORMULA;
  }
  return formula;
}

export interface Fit {
  titleFit: number;
  profileFit: number | null;
}

export function matchScore(formula: MatchFormula, fit: Fit, check: FactCheck): number {
  const value = fit.profileFit === null ? fit.titleFit : formula.titleWeight * fit.titleFit + formula.profileWeight * fit.profileFit;
  const placed = (100 * (value - formula.floor)) / (formula.ceiling - formula.floor);
  let score = clamp(clamp(placed) + levelAdjustment(formula, check.level));
  for (const unmet of check.unmet) {
    if (!unmet.caps) continue;
    const cap =
      unmet.kind === "credential" ? formula.credentialCap : unmet.kind === "graduation" ? formula.windowCap : formula.citizenshipCap;
    score = Math.min(score, cap);
  }
  return Math.round(score);
}

function levelAdjustment(formula: MatchFormula, level: FactCheck["level"]): number {
  if (level === "fits") return formula.levelFits;
  if (typeof level !== "number") return 0;
  return level === 1 ? formula.levelOneAbove : formula.levelTwoAbove;
}

function clamp(score: number): number {
  return Math.min(100, Math.max(0, score));
}
