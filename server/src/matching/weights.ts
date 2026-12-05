// The match model (matchFormula.ts) as trained: written by npm run calibrate -- --retrain --save (on the calibration
// labels) or --with-feedback --save (on them and real users' behaviour), which bump the version, so a new model ships as
// a code change.
// Version 5, trained 2026-12-05: the model without title embeddings, its role match read from the job's summary (lambda
// 0.03, tau 0.25, cross-validated 0.231; TEST 0.169 against v4's 0.157).
import type { Weights } from "./matchFormula.js";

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
  } satisfies Weights,
};
