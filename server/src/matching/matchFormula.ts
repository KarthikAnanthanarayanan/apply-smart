// How a user's matches are picked and graded, with no AI call. For every open job, the scoring SQL (shortlist.ts) works
// out eight signals for the user, multiplies each by its weight (the MODEL below, learned from labelled jobs:
// learnWeights.ts) and adds them up: the job's evidence total. That gives its chance of being a good match, and its
// score. Every user's jobs are scored with the same weights; only their signals differ. The signals, for one user:
//   roleMatch     how alike its summary (its cleaned title, field and level: jobSummaryText) and the nearest of the
//                 user's role summaries (the role, its field and their level: roleSummaryText) are: the cosine
//                 similarity of their embeddings
//   resumeFitVsYourAverage  how much more its ad resembles the user's resume than the average open job's ad does: 0
//                 for an average ad, 1 for one a typical spread above it (standard deviations); 0 when it has no ad
//   levelUnknown  1 when the job states no level
//   levelTwoAbove 1 when the job is two or more grades above the user's (shortlist.ts: GRADES, from its level, stage and
//                 leads: jobFacts; the user's from their level, years and roles: personGrade)
//   studentPlainRole  1 when the user is a student (factChecks' personStage) and the job is neither an internship nor a
//                 graduate program
//   internshipAfterStudy  1 when it's an internship and the user isn't studying
//   nearYou       1 when the job is within about an hour of where the user lives (nearby.ts), or remote; for someone
//                 who wants remote work only, 1 only when it's remote; 1 for every job when their resume doesn't say
//   inYourState   the same for their state: 1 when the job is in it, or remote
// The job's evidence total is the starting point plus each signal times its weight; its chance of being a good match is
// 1 / (1 + e^-evidenceTotal), which turns any total into a number between 0 and 1 (0 gives a chance of a half).
// The score shown is that curve stretched and shifted (SCORE_STRETCH, SCORE_SHIFT), between MIN_SCORE and MAX_SCORE:
// the same order as the chance, spread so the numbers read well. A graduation window the user shows they don't meet
// then scales it into the range below windowCap (score * windowCap / MAX_SCORE), so capped jobs keep their order. Yours
// is every job not applied to scoring cutoff or more, topped up with the next best to minYours (or every open job, when
// fewer); the jobs the user applied to are graded too, and More roles has the rest, unscored.
export const MIN_SCORE = 1;
export const MAX_SCORE = 99;
export const FEATURES = [
  "roleMatch",
  "resumeFitVsYourAverage",
  "levelUnknown",
  "levelTwoAbove",
  "studentPlainRole",
  "internshipAfterStudy",
  "nearYou",
  "inYourState",
] as const;
export type Feature = (typeof FEATURES)[number];
export type Weights = Record<Feature, number>;

// The model as trained from the labelled jobs: its version, when it was trained, and its starting point and weights. The
// nightly recalibration saves newer versions in match_models, and scoring uses the newest (modelInUse.ts).
// Version 7, trained 2026-12-06: the signals cut from 21 to these 8, each kept only when taking it out made the
// ranking clearly worse for test people it wasn't learned from (and title embeddings, word overlap, field and stage
// matches, the other level steps and the gap to the user's best added nothing). Learned from the jobs labelled GOOD,
// OKAY or BAD for 40 test people across every level and 27 occupations, the weight restraint picked by 4 practice
// rounds over them. Checked on 18 other people (mistake score 0.18 against version 6's 0.25 on the same jobs) and,
// once, on 15 more held back to the end (0.25 against 0.34).
export const MODEL = {
  version: 7,
  trained: "2026-12-06",
  startingPoint: -32.2114,
  weights: {
    roleMatch: 28.018,
    resumeFitVsYourAverage: 0.4207,
    levelUnknown: 0.8197,
    levelTwoAbove: -2.3907,
    studentPlainRole: -2.3482,
    internshipAfterStudy: -4.5668,
    nearYou: 1.2653,
    inYourState: 2.2682,
  } satisfies Weights,
  learnedWith: { weightRestraint: 0.01, sharpness: 0.25 },
};

// How the score shown is made from the evidence total: 100 / (1 + e^-(SCORE_STRETCH * evidenceTotal + SCORE_SHIFT)).
// The chance itself is the same curve with 1 and 0, and it's often low even for a good job (a GOOD job's median chance
// was 0.4), so shown as it is a strong match read as 40. Stretching and shifting the curve changes no job's order, and
// was fitted so that, over the labelled jobs, GOOD jobs mostly score 70 to 95, OKAY 40 to 70 and BAD under 30, with a
// typical top 20 spanning 40 points or more. The same for every user and every model version: the nightly
// recalibration learns weights whose evidence totals are sized as chances, as these were, so it keeps this step.
export const SCORE_STRETCH = 1.28;
export const SCORE_SHIFT = 1.52;

// The model's weights are the trained ones above; the rest of how Yours is picked and capped is fixed here.
export const MATCH_FORMULA = {
  startingPoint: MODEL.startingPoint,
  weights: MODEL.weights as Weights,
  minYours: 250,
  cutoff: 30,
  windowCap: 35,
};
export type MatchFormula = typeof MATCH_FORMULA;

// A job's evidence total: the starting point plus each feature times its weight.
export function evidenceTotal(formula: Pick<MatchFormula, "startingPoint" | "weights">, features: Record<Feature, number>): number {
  let total = formula.startingPoint;
  for (const feature of FEATURES) total += formula.weights[feature] * features[feature];
  return total;
}

// The chance a job with these features is a good match.
export function chanceOfGoodMatch(formula: Pick<MatchFormula, "startingPoint" | "weights">, features: Record<Feature, number>): number {
  return 1 / (1 + Math.exp(-evidenceTotal(formula, features)));
}

// A job's score from its evidence total and the cap its unmet requirements set (MAX_SCORE with none): the stretched and
// shifted curve, then the cap. The scoring SQL works out the same (shortlist.ts); the tests check it against this.
export function matchScore(evidence: number, cap: number = MAX_SCORE): number {
  const shown = 100 / (1 + Math.exp(-(SCORE_STRETCH * evidence + SCORE_SHIFT)));
  return Math.round(clamp((clamp(shown) * cap) / MAX_SCORE));
}

function clamp(score: number): number {
  return Math.min(MAX_SCORE, Math.max(MIN_SCORE, score));
}
