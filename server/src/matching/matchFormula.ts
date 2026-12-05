import { z } from "zod";
import { MODEL } from "./weights.js";

// How a user's matches are picked and graded, with no AI call: a logistic regression learned from labelled jobs
// (npm run calibrate -- --retrain, weights.ts), worked out in Postgres for every open job (shortlist.ts). A job's features, for one user:
//   roleMatch     the cosine similarity of its summary (its title without stage and seniority words, field, level and
//                 required credentials: jobSummaryText) to the nearest of the user's role summaries (the role, its field,
//                 their level and credentials: roleSummaryText)
//   roleMatchGap  roleMatch less the user's best roleMatch over every open job (0 for their best job, below 0 else)
//   fitZ          how far its ad's similarity to their profile sits from the mean over every open job's ad, in standard
//                 deviations of those (0 when it has no ad)
//   hasAd         1 when it has an ad
//   levelBelow, levelFits, levelOneAbove, levelTwoAbove, levelThreeAbove
//                 1 when its grades (shortlist.ts: GRADES, from its level, stage and leads: jobFacts) are below the user's
//                 grade (personGrade: their level, years and roles), take it in, or start one, two or three or more
//                 above it; all 0 when it states no level
//   titleWordOverlap  the share of the words of the user's role its title has, the most over their roles (signals.ts:
//                 titleWords, wordOverlap)
//   fieldMatch    1 when its title's field (titleField) is the field of the role its summary is nearest
//   stagePreferred    1 when it's the stage a student wants first: an internship for an early student, a graduate
//                 program for a final-year one (factChecks' personStage, jobFacts' stage)
//   stageOther    1 when it's the other student stage: a graduate program for an early student, an internship for a
//                 final-year one
//   internshipAfterStudy  1 when it's an internship and the user isn't studying
// p = 1 / (1 + e^-(intercept + the sum of each weight times its feature)), the chance the job is a good match.
// Its score is 100p, between MIN_SCORE and MAX_SCORE: no job is a sure thing or hopeless. A hard requirement then
// scales it into the range below its cap, so capped jobs keep their order: a credential they don't show to
// credentialCap, and a graduation window they show they don't meet to windowCap (score * cap / MAX_SCORE). Yours is
// every job not applied to scoring cutoff or more, topped up with the next best to minYours (or every open job, when
// fewer); the jobs the user applied to are graded too, and More roles has the rest, unscored.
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
  "levelThreeAbove",
  "titleWordOverlap",
  "fieldMatch",
  "stagePreferred",
  "stageOther",
  "internshipAfterStudy",
] as const;
export type Feature = (typeof FEATURES)[number];
export type Weights = Record<Feature, number>;

// The model's weights are the trained ones in weights.ts; the rest of how Yours is picked and capped is fixed here.
export const MATCH_FORMULA = {
  intercept: MODEL.intercept,
  weights: MODEL.weights as Weights,
  minYours: 250,
  cutoff: 30,
  credentialCap: 40,
  windowCap: 35,
};
export type MatchFormula = typeof MATCH_FORMULA;

const FormulaSchema = z
  .object({
    intercept: z.number(),
    weights: z.object(Object.fromEntries(FEATURES.map((feature) => [feature, z.number()])) as Record<Feature, z.ZodNumber>).strict(),
    minYours: z.number().int().min(0),
    cutoff: z.number().min(0).max(100),
    credentialCap: z.number().min(0).max(100),
    windowCap: z.number().min(0).max(100),
  })
  .partial()
  .strict();

// The formula with a formula file's values over the live one (npm run calibrate -- --formula measures another model so).
export function formulaWith(override: unknown): MatchFormula {
  return { ...MATCH_FORMULA, ...FormulaSchema.parse(override) };
}

// weights.ts with this model in it, as npm run calibrate -- --retrain --save or --with-feedback --save writes it. about: the comment's sentence on
// how it was trained.
export function weightsFile(model: { version: number; trained: string; intercept: number; weights: Weights }, about: string): string {
  const words = `Version ${model.version}, trained ${model.trained}: ${about}`.split(" ");
  const lines: string[] = [];
  let line = "//";
  for (const word of words) {
    if (`${line} ${word}`.length > 120) {
      lines.push(line);
      line = "//";
    }
    line += ` ${word}`;
  }
  lines.push(line);
  return [
    "// The match model (matchFormula.ts) as trained: written by npm run calibrate -- --retrain --save (on the calibration",
    "// labels) or --with-feedback --save (on them and real users' behaviour), which bump the version, so a new model ships as",
    "// a code change.",
    ...lines,
    'import type { Weights } from "./matchFormula.js";',
    "",
    "export const MODEL = {",
    `  version: ${model.version},`,
    `  trained: ${JSON.stringify(model.trained)},`,
    `  intercept: ${model.intercept},`,
    "  weights: {",
    ...FEATURES.map((feature) => `    ${feature}: ${model.weights[feature]},`),
    "  } satisfies Weights,",
    "};",
    "",
  ].join("\n");
}

// The chance a job with these features is a good match.
export function probability(formula: Pick<MatchFormula, "intercept" | "weights">, features: Record<Feature, number>): number {
  let logit = formula.intercept;
  for (const feature of FEATURES) logit += formula.weights[feature] * features[feature];
  return 1 / (1 + Math.exp(-logit));
}

// A job's score from its chance of being a good match and the cap its unmet requirements set (MAX_SCORE with none).
// The scoring SQL works out the same (shortlist.ts); this is for retraining, which replays it.
export function matchScore(p: number, cap: number = MAX_SCORE): number {
  return Math.round(clamp((clamp(100 * p) * cap) / MAX_SCORE));
}

function clamp(score: number): number {
  return Math.min(MAX_SCORE, Math.max(MIN_SCORE, score));
}
