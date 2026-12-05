// How a user's matches are picked and graded, with no AI call: a logistic regression learned from labelled jobs
// (weights.ts), worked out in Postgres for every open job (shortlist.ts). A job's features, for one user:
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

// The model as trained: its version, when it was trained, and its intercept and weights. Retraining rewrites this block
// (between the markers) and nothing else in the file.
// MODEL START
// Version 5, trained 2026-12-05: the model without title embeddings, its role match read from the job's summary (lambda
// 0.03, tau 0.25, cross-validated 0.231; TEST 0.169 against v4's 0.157).
export const MODEL = {
  version: 5,
  trained: "2026-12-05",
  intercept: -29.8947,
  weights: {
    roleMatch: 29.7055,
    roleMatchGap: -11.483,
    fitZ: 0.735,
    hasAd: -1.7678,
    levelBelow: 0.4243,
    levelFits: 0.2086,
    levelOneAbove: -0.0004,
    levelTwoAbove: -0.4722,
    levelThreeAbove: -2.9314,
    titleWordOverlap: 1.4201,
    fieldMatch: 0.1809,
    stagePreferred: 0.0622,
    stageOther: -3.5284,
    internshipAfterStudy: -0.6249,
    studentPlainRole: 0,
    levelUnknown: 0,
    nearYou: 0,
    inYourState: 0,
    placeUnknown: 0,
    levelTwoBelow: 0,
    levelUnknownForBeginner: 0,
  } satisfies Weights,
  learnedWith: { weightRestraint: 0.03, sharpness: 0.25 },
};
// MODEL END

// The model's weights are the trained ones above; the rest of how Yours is picked and capped is fixed here.
export const MATCH_FORMULA = {
  intercept: MODEL.intercept,
  weights: MODEL.weights as Weights,
  minYours: 250,
  cutoff: 30,
  credentialCap: 40,
  windowCap: 35,
};
export type MatchFormula = typeof MATCH_FORMULA;

// The chance a job with these features is a good match.
export function probability(formula: Pick<MatchFormula, "intercept" | "weights">, features: Record<Feature, number>): number {
  let logit = formula.intercept;
  for (const feature of FEATURES) logit += formula.weights[feature] * features[feature];
  return 1 / (1 + Math.exp(-logit));
}

// A job's score from its chance of being a good match and the cap its unmet requirements set (MAX_SCORE with none).
// The scoring SQL works out the same (shortlist.ts); the tests check it against this.
export function matchScore(p: number, cap: number = MAX_SCORE): number {
  return Math.round(clamp((clamp(100 * p) * cap) / MAX_SCORE));
}

function clamp(score: number): number {
  return Math.min(MAX_SCORE, Math.max(MIN_SCORE, score));
}
