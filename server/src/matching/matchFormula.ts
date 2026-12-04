import { z } from "zod";
import type { FactCheck } from "./factChecks.js";

// How a user's matches are picked and graded, with no AI call: a logistic regression learned from labelled jobs
// (npm run matching:retrain), worked out in Postgres for every open job (shortlist.ts). A job's features, for one user:
//   roleMatch     the cosine similarity of its title, without stage and seniority words (baseTitle), to the nearest of
//                 the user's roles
//   roleMatchGap  roleMatch less the user's best roleMatch over every open job (0 for their best title, below 0 else)
//   fitZ          how far its ad's similarity to their profile sits from the mean over every open job's ad, in standard
//                 deviations of those (0 when it has no ad)
//   hasAd         1 when it has an ad
//   levelBelow, levelFits, levelOneAbove, levelTwoAbove
//                 1 when its seniority is below the user's level, in it, one level above, or two or more above (job
//                 seniorities map to profile levels as factChecks' SENIORITY_LEVELS says); all 0 when it states none
// p = 1 / (1 + e^-(intercept + the sum of each weight times its feature)), the chance the job is a good match.
// Its score is 100p, between MIN_SCORE and MAX_SCORE: no job is a sure thing or hopeless. A hard requirement then
// scales it into the range below its cap, so capped jobs keep their order: a credential they don't show to
// credentialCap, and a graduation window or citizenship they show they don't meet to windowCap or citizenshipCap
// (score * cap / MAX_SCORE). Yours is the minYours jobs not applied to with the highest p, or every one with a p of 0.5
// or more when there are more of them; the jobs the user applied to are graded too, and More roles has the rest.
// floor is only for a role the user removes: their matches stay when a remaining role's title is this similar.
export const MIN_SCORE = 1;
export const MAX_SCORE = 99;
export const FEATURES = [
  "roleMatch",
  "roleMatchGap",
  "fitZ",
  "hasAd",
  "levelBelow",
  "levelFits",
  "levelOneAbove",
  "levelTwoAbove",
] as const;
export type Feature = (typeof FEATURES)[number];
export type Weights = Record<Feature, number>;

// Fitted on the labelled jobs of server/src/test-resumes/calibration (labels.json, the tune split; strength chosen on
// validate), as npm run matching:retrain prints them.
export const DEFAULT_MATCH_FORMULA = {
  intercept: -23.2417,
  weights: {
    roleMatch: 25.7314,
    roleMatchGap: -0.7627,
    fitZ: 0.7417,
    hasAd: -2.0091,
    levelBelow: -0.0646,
    levelFits: 0.06,
    levelOneAbove: -0.0798,
    levelTwoAbove: -1.1914,
  } as Weights,
  minYours: 250,
  floor: 0.8,
  credentialCap: 40,
  windowCap: 35,
  citizenshipCap: 35,
};
export type MatchFormula = typeof DEFAULT_MATCH_FORMULA;

const FormulaSchema = z
  .object({
    intercept: z.number(),
    weights: z.object(Object.fromEntries(FEATURES.map((feature) => [feature, z.number()])) as Record<Feature, z.ZodNumber>).strict(),
    minYours: z.number().int().min(0),
    floor: z.number().min(-1).max(1),
    credentialCap: z.number().min(0).max(100),
    windowCap: z.number().min(0).max(100),
    citizenshipCap: z.number().min(0).max(100),
    trained: z.record(z.string(), z.unknown()), // what retraining recorded: when, on what, how it did
  })
  .partial()
  .strict();

// The formula with the match_formula setting's values over the defaults. A setting that isn't a valid override is
// ignored, with a warning, so a typo in it never stops scoring.
export function readMatchFormula(setting: unknown): MatchFormula {
  if (setting === null || setting === undefined) return DEFAULT_MATCH_FORMULA;
  const parsed = FormulaSchema.safeParse(setting);
  if (!parsed.success) {
    console.warn(`The match_formula setting isn't valid, so the default formula is used: ${JSON.stringify(setting)}`);
    return DEFAULT_MATCH_FORMULA;
  }
  const { trained: _, ...override } = parsed.data;
  return { ...DEFAULT_MATCH_FORMULA, ...override };
}

// The chance a job with these features is a good match.
export function probability(formula: Pick<MatchFormula, "intercept" | "weights">, features: Record<Feature, number>): number {
  let logit = formula.intercept;
  for (const feature of FEATURES) logit += formula.weights[feature] * features[feature];
  return 1 / (1 + Math.exp(-logit));
}

// A job's score from its chance of being a good match and what its facts say about the user.
export function matchScore(formula: MatchFormula, p: number, check: FactCheck): number {
  let cap = MAX_SCORE;
  for (const unmet of check.unmet) {
    if (!unmet.caps) continue;
    cap = Math.min(
      cap,
      unmet.kind === "credential" ? formula.credentialCap : unmet.kind === "graduation" ? formula.windowCap : formula.citizenshipCap,
    );
  }
  return Math.round(clamp((clamp(100 * p) * cap) / MAX_SCORE));
}

function clamp(score: number): number {
  return Math.min(MAX_SCORE, Math.max(MIN_SCORE, score));
}
