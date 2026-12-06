// RULE: a score is about how well the job fits the user, and nothing else. Its signals compare the job's title, summary
// and ad with the user's wanted roles and resume, and its level and stage with theirs. Never the job's location, state,
// work mode, job type, pay, posting date, company or logo: the user filters on those. Every signal is listed in FEATURES,
// and the nightly recalibration only reweights these (modelInUse.ts takes a saved model only when it has a weight for
// exactly them), so it can't add one.
//
// How a user's matches are picked and graded, with no AI call. For every open job, the scoring SQL (shortlist.ts) works
// out ten signals for the user, multiplies each by its weight (the MODEL below, learned from labelled jobs:
// learnWeights.ts) and adds them up: the job's evidence total. That gives its chance of being a good match, and its
// score. Every user's jobs are scored with the same weights; only their signals differ. The signals, for one user:
//   roleMatch     how alike its summary (its cleaned title, field and level: jobSummaryText) and the nearest of the
//                 user's role summaries (the role, its field and their level: roleSummaryText) are: the cosine
//                 similarity of their embeddings
//   titleMatch    the same for the role its title names (jobTitleText) and the nearest of the user's roles
//                 (roleTitleText), without field or level
//   resumeFitVsYourAverage  how much more its ad resembles the user's resume than the average open job's ad does: 0
//                 for an average ad, 1 for one a typical spread above it (standard deviations); 0 when it has no ad
//   levelUnknown  1 when the job states no level
//   levelTwoAbove 1 when the job is two or more grades above the user's (shortlist.ts: GRADES, from its level, stage and
//                 leads: jobFacts; the user's from their level, years and roles: personGrade)
//   levelTwoBelow 1 when the job's highest grade is two or more below the user's: one level below is often a fair step
//                 back, two or more mostly isn't
//   studentPlainRole  1 when the user is a student (factChecks' personStage) and the job is neither an internship nor a
//                 graduate program
//   internshipAfterStudy  1 when it's an internship and the user isn't studying
//   graduateBeforeFinalYear  1 when it's a graduate program and the user is a student more than a year from finishing
//                 (personStage early), who is after internships: of equal fit, their internships come first, then
//                 graduate programs, then other jobs (studentPlainRole)
//   graduateWhenExperienced  1 when it's a graduate program and the user is mid-level or above (personGrade 2 or more) or
//                 has more than 2 years' experience: like internships, graduate programs have hard eligibility cutoffs
// The job's evidence total is the starting point plus each signal times its weight; its chance of being a good match is
// 1 / (1 + e^-evidenceTotal), which turns any total into a number between 0 and 1 (0 gives a chance of a half).
// The score shown is the evidence total read off SCORE_CURVE, the same for every user: a higher total always scores
// higher. Yours is every job not applied to scoring cutoff or
// more, topped up with the next best to minYours (or every open job, when fewer); the jobs the user applied to are
// graded too, and More roles has the rest, unscored.
export const MIN_SCORE = 0;
export const MAX_SCORE = 100;
export const FEATURES = [
  "roleMatch",
  "resumeFitVsYourAverage",
  "levelUnknown",
  "levelTwoAbove",
  "studentPlainRole",
  "internshipAfterStudy",
  "titleMatch",
  "graduateBeforeFinalYear",
  "levelTwoBelow",
  "graduateWhenExperienced",
] as const;
export type Feature = (typeof FEATURES)[number];
export type Weights = Record<Feature, number>;

// The model as trained from the labelled jobs: its version, when it was trained, and its starting point and weights. The
// nightly recalibration saves newer versions in match_models, and scoring uses the newest (modelInUse.ts).
// Version 8, trained 2026-12-06: version 7's signals without the two about where the job is, plus titleMatch (a title
// word overlap made the ranking worse for test people it wasn't learned from). A one-grade-up signal ranked those people
// better but put a senior dentist's job below unrelated ones for a dentist, so it isn't one: a job in the user's own
// role outranks other work whatever its level. Learned from the jobs labelled GOOD, OKAY or BAD, never for where they
// are, for 40 test people across every level and 27 occupations, the weight restraint picked by 5 practice rounds over
// them. Checked on 17 other people (mistake score 0.34, against 0.36 for version 7's weights without its location
// signals) and, once, on 15 more held back to the end (0.36 against 0.40).
// Version 9 (2026-12-06) is version 8 plus graduateBeforeFinalYear, every other weight unchanged, so no one but a
// student more than a year from finishing scores differently. Its weight is set, not learned: the labelled jobs predate
// the rule it carries (they mark graduate programs no worse than internships for such a student). At -0.75 a graduate
// program scores about 5 to 10 points under an internship of the same fit on SCORE_CURVE, so one in their role stays
// over 80 while it falls below their internships in it.
// Version 10 (2026-12-07) is version 9 plus levelTwoBelow (-1, the mirror of levelTwoAbove, a little stronger as people
// stretch up more often than they drop two levels) and graduateWhenExperienced (-3.5, mirroring internshipAfterStudy:
// a 2027 graduate dentist program no longer scores 88 for a practising dentist). Both are set, not learned, every other
// weight unchanged; the nightly recalibration moves them from here once there's enough feedback.
export const MODEL = {
  version: 10,
  trained: "2026-12-07",
  startingPoint: -39.1882,
  weights: {
    roleMatch: 31.6814,
    resumeFitVsYourAverage: 0.5725,
    levelUnknown: 1.1232,
    levelTwoAbove: -0.52,
    studentPlainRole: -3.9115,
    internshipAfterStudy: -4.0201,
    titleMatch: 6.9556,
    graduateBeforeFinalYear: -0.75,
    levelTwoBelow: -1,
    graduateWhenExperienced: -3.5,
  } satisfies Weights,
  learnedWith: { weightRestraint: 0.001, sharpness: 0.25 },
};

// How the score shown is made from the evidence total: a smooth curve through these points ([evidence total, score,
// slope there]), each piece between two a cubic with the slopes given (a monotone cubic spline, so it only climbs and
// bends gently: at most about 35 points per unit of evidence), 0 below the first and 100 above the last. Fitted on the
// labelled jobs so BAD jobs mostly score under 30, OKAY 30 to 70 and GOOD 70 or more, spread through each band: 30 and
// 70 are the totals that best split BAD from OKAY and OKAY from GOOD, 15 the median of the BAD jobs under 30, 85 of the
// GOOD over 70, 95 of their top 5%. The same for every user and every model version: the nightly recalibration learns
// weights whose evidence totals are sized as chances, as these were, so it keeps this curve.
export const SCORE_CURVE: readonly (readonly [number, number, number])[] = [
  [-7.1, 0, 4.3],
  [-3.64, 15, 5.9],
  [-1.82, 30, 13.1],
  [-0.41, 70, 18.5],
  [0.66, 85, 9],
  [2.21, 95, 4.8],
  [3.5, 100, 3.9],
];

// Each piece of SCORE_CURVE as score = a + b·t + c·t² + d·t³, t the evidence total past its start: the curve as matchScore
// and the scoring SQL (shortlist.ts) both work it out.
export const SCORE_PIECES = SCORE_CURVE.slice(1).map(([x1, y1, m1], i) => {
  const [x0, y0, m0] = SCORE_CURVE[i]!;
  const h = x1 - x0;
  const slope = (y1 - y0) / h;
  return { from: x0, a: y0, b: m0, c: (3 * slope - 2 * m0 - m1) / h, d: (m0 + m1 - 2 * slope) / (h * h) };
});

// The model's weights are the trained ones above; the rest of how Yours is picked is fixed here.
export const MATCH_FORMULA = {
  startingPoint: MODEL.startingPoint,
  weights: MODEL.weights as Weights,
  minYours: 250,
  cutoff: 30,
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

// A job's score from its evidence total: SCORE_CURVE, rounded. The scoring SQL works out the same (shortlist.ts); the tests check it against this.
export function matchScore(evidence: number): number {
  return Math.round(curveScore(evidence));
}

// SCORE_CURVE at an evidence total, unrounded.
export function curveScore(evidence: number): number {
  const [first, last] = [SCORE_CURVE[0]!, SCORE_CURVE.at(-1)!];
  if (evidence <= first[0]) return first[1];
  if (evidence >= last[0]) return last[1];
  const { from, a, b, c, d } = SCORE_PIECES.findLast((piece) => evidence >= piece.from)!;
  const t = evidence - from;
  return a + t * (b + t * (c + t * d));
}
