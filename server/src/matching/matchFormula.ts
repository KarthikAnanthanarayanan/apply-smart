import { z } from "zod";
import type { FactCheck } from "./factChecks.js";

// How a user's matches are picked and graded, with no AI call (the shortlist SQL works out the fits; see shortlist.ts).
// For each of the user's roles r, best[r] is the highest cosine similarity of its embedding to any job's title, and
// cutoff[r] = max(best[r] - margin, floor). A job is shortlisted when its title is at least cutoff[r] similar to any
// role, or when it's among the user's top resumePct percent of jobs by how similar its ad is to their profile, at most
// topN of them (whatever its title). Its titleFit places its title's similarity between cutoff[r] and best[r] (0 to 1,
// the best across roles; 1 for a role whose best is within 0.01 of its cutoff; 0 for a job only its ad found). Its
// resumeFit places its ad's similarity to the profile between the user's 10th percentile (0) and 99th percentile (1)
// across jobs with ads, a job with no ad taking the median's place. Its score is 100 * (titleWeight * titleFit +
// resumeWeight * resumeFit).
// The job's seniority then moves it: up levelFits when it's the user's level, down levelOneAbove or levelTwoAbove when
// it's one, or two or more, levels above it (job seniorities map to profile levels as factChecks' SENIORITY_LEVELS
// says; a job below their level or stating none isn't moved). Last, a hard requirement caps it: a credential they don't
// show at credentialCap, and a graduation window or citizenship they show they don't meet at windowCap or
// citizenshipCap. Calibrated against labelled jobs: see server/src/test-resumes/calibration/.
export const DEFAULT_MATCH_FORMULA = {
  margin: 0.06,
  floor: 0.75,
  titleWeight: 0.6,
  resumeWeight: 0.4,
  resumePct: 2,
  topN: 50,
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
    margin: z.number().min(0).max(1),
    floor: z.number().min(-1).max(1),
    titleWeight: z.number().min(0).max(1),
    resumeWeight: z.number().min(0).max(1),
    resumePct: z.number().gt(0).max(100),
    topN: z.number().int().min(0),
    levelFits: z.number(),
    levelOneAbove: z.number(),
    levelTwoAbove: z.number(),
    credentialCap: z.number().min(0).max(100),
    windowCap: z.number().min(0).max(100),
    citizenshipCap: z.number().min(0).max(100),
  })
  .partial()
  .strict();

// The formula with the match_formula setting's values over the defaults. A setting that isn't a valid override, or
// whose weights don't add up to 1, is ignored, with a warning, so a typo in it never stops scoring.
export function readMatchFormula(setting: unknown): MatchFormula {
  if (setting === null || setting === undefined) return DEFAULT_MATCH_FORMULA;
  const parsed = FormulaSchema.safeParse(setting);
  const formula = parsed.success ? { ...DEFAULT_MATCH_FORMULA, ...parsed.data } : null;
  if (!formula || Math.abs(formula.titleWeight + formula.resumeWeight - 1) > 1e-9) {
    console.warn(`The match_formula setting isn't valid, so the default formula is used: ${JSON.stringify(setting)}`);
    return DEFAULT_MATCH_FORMULA;
  }
  return formula;
}

export interface Fit {
  titleFit: number; // 0 to 1
  resumeFit: number; // 0 to 1
}

export function matchScore(formula: MatchFormula, fit: Fit, check: FactCheck): number {
  const fitted = 100 * (formula.titleWeight * fit.titleFit + formula.resumeWeight * fit.resumeFit);
  let score = clamp(clamp(fitted) + levelAdjustment(formula, check.level));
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
