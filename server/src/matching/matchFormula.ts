// How a user's matches are picked and graded, with no AI call. For every open job, the scoring SQL (shortlist.ts) works
// out a handful of signals for the user, multiplies each by its weight (the MODEL below, learned from labelled
// jobs: learnWeights.ts) and adds them up: the job's evidence total. That gives its chance of being a good match, and
// its score. Every user's jobs are scored with the same weights; only their signals differ. The signals, for one user:
//   roleMatch     the cosine similarity of its summary (its title without stage and seniority words, field, level and
//                 required credentials: jobSummaryText) to the nearest of the user's role summaries (the role, its field,
//                 their level and credentials: roleSummaryText)
//   roleMatchGap  roleMatch less the user's best roleMatch over every open job (0 for their best job, below 0 else)
//   resumeFitVsYourAverage  how much more its ad resembles the user's resume than the average open job's ad does: 0
//                 for an average ad, 1 for one a typical spread above it (standard deviations); 0 when it has no ad
//   hasAd         1 when it has an ad
//   levelBelow, levelFits, levelOneAbove, levelTwoAbove, levelThreeAbove
//                 1 when its grades (shortlist.ts: GRADES, from its level, stage and leads: jobFacts) are below the user's
//                 grade (personGrade: their level, years and roles), take it in, or start one, two or three or more
//                 above it; all 0 when it states no level
//   titleWordOverlap  the share of the words of the user's role its title has, the most over their roles (signals.ts:
//                 titleWords, wordOverlap)
//   fieldMatch    1 when its title's field (titleField) is the field of the role its summary is nearest
//   stagePreferred    1 when it's the stage a student wants first in their own field: an internship for an early
//                 student, a graduate program for a final-year one (factChecks' personStage, jobFacts' stage), whose
//                 title is in the field of the role its summary is nearest and shares a core word (signals.ts:
//                 coreWords) with one of their roles. An internship in another field gets 0.
//   stageOther    1 when it's the other student stage: a graduate program for an early student, an internship for a
//                 final-year one
//   internshipAfterStudy  1 when it's an internship and the user isn't studying
//   studentPlainRole  1 when the user is an early or final-year student and the job is neither an internship nor a
//                 graduate program
//   levelUnknown  1 when the job states no level
//   nearYou       1 when the job is within about an hour of where the user lives (nearby.ts), or remote; for someone
//                 who wants remote work only, 1 only when it's remote; 1 for every job when their resume doesn't say
//   inYourState   the same for their state: 1 when the job is in it, or remote
//   placeUnknown  1 when the job states no place at all and isn't remote (0 when the user's home isn't known)
//   levelTwoBelow 1 when the job's grades end two or more below the user's (an executive shown a manager's job)
//   levelUnknownForBeginner  1 when the job states no level and the user is a student, graduate or junior (grade 0
//                 or 1): for them a plain "Civil Engineer" is usually a job for someone with experience
// The job's evidence total is the starting point plus each signal times its weight; its chance of being a good match is
// 1 / (1 + e^-evidenceTotal), which turns any total into a number between 0 and 1 (0 gives a chance of a half).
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
  "resumeFitVsYourAverage",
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
  "studentPlainRole",
  "levelUnknown",
  "nearYou",
  "inYourState",
  "placeUnknown",
  "levelTwoBelow",
  "levelUnknownForBeginner",
] as const;
export type Feature = (typeof FEATURES)[number];
export type Weights = Record<Feature, number>;

// The model as trained from the labelled jobs: its version, when it was trained, and its starting point and weights. The
// nightly recalibration saves newer versions in match_models, and scoring uses the newest (modelInUse.ts).
// Version 6, trained 2026-12-06: learned from 4,252 jobs labelled GOOD, OKAY or BAD for 40 test people across every
// level (school leavers to executives, students in their first and final years) and 27 occupations, with the weight
// restraint picked by 4 practice rounds over those people (0.277 mistakes on people it didn't learn from). Checked on
// 18 other people (mistake score 0.21 against version 5's 0.62) and, once, on 15 more held back to the end (0.33
// against 0.55). New in this version: where the job is against where the user lives (nearYou, inYourState,
// placeUnknown), a job two or more levels below them, and a job with no stated level for a beginner.
export const MODEL = {
  version: 6,
  trained: "2026-12-06",
  startingPoint: -24.6477,
  weights: {
    roleMatch: 18.7291,
    roleMatchGap: -11.0592,
    resumeFitVsYourAverage: 0.414,
    hasAd: -0.6345,
    levelBelow: 0.4665,
    levelFits: 0.5072,
    levelOneAbove: -0.5644,
    levelTwoAbove: -1.9536,
    levelThreeAbove: -2.3434,
    titleWordOverlap: 0.7021,
    fieldMatch: 0.01,
    stagePreferred: 1.8259,
    stageOther: -1.5698,
    internshipAfterStudy: -3.9647,
    studentPlainRole: -1.6911,
    levelUnknown: 0.1707,
    nearYou: 1.0057,
    inYourState: 3.3363,
    placeUnknown: 1.3997,
    levelTwoBelow: -0.7361,
    levelUnknownForBeginner: 0.8844,
  } satisfies Weights,
  learnedWith: { weightRestraint: 0.01, sharpness: 0.25 },
};

// The model's weights are the trained ones above; the rest of how Yours is picked and capped is fixed here.
export const MATCH_FORMULA = {
  startingPoint: MODEL.startingPoint,
  weights: MODEL.weights as Weights,
  minYours: 250,
  cutoff: 30,
  credentialCap: 40,
  windowCap: 35,
};
export type MatchFormula = typeof MATCH_FORMULA;

// The chance a job with these features is a good match.
export function chanceOfGoodMatch(formula: Pick<MatchFormula, "startingPoint" | "weights">, features: Record<Feature, number>): number {
  let evidenceTotal = formula.startingPoint;
  for (const feature of FEATURES) evidenceTotal += formula.weights[feature] * features[feature];
  return 1 / (1 + Math.exp(-evidenceTotal));
}

// A job's score from its chance of being a good match and the cap its unmet requirements set (MAX_SCORE with none).
// The scoring SQL works out the same (shortlist.ts); the tests check it against this.
export function matchScore(chance: number, cap: number = MAX_SCORE): number {
  return Math.round(clamp((clamp(100 * chance) * cap) / MAX_SCORE));
}

function clamp(score: number): number {
  return Math.min(MAX_SCORE, Math.max(MIN_SCORE, score));
}
