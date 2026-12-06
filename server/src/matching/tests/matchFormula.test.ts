import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MATCH_FORMULA,
  FEATURES,
  MAX_SCORE,
  MIN_SCORE,
  MODEL,
  SCORE_CURVE,
  curveScore,
  matchScore,
  chanceOfGoodMatch,
  type Feature,
} from "../matchFormula.js";

const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
const EVIDENCE = Array.from({ length: 201 }, (_, i) => -10 + i / 10);

describe("the trained model", () => {
  it("is MODEL's, with every feature weighted", () => {
    assert.equal(MATCH_FORMULA.startingPoint, MODEL.startingPoint);
    assert.deepEqual(Object.keys(MATCH_FORMULA.weights).sort(), [...FEATURES].sort());
    assert.ok(Number.isInteger(MODEL.version) && /^\d{4}-\d{2}-\d{2}$/.test(MODEL.trained));
  });

  it("scores fit only: no signal about where the job is, its work mode, type, pay, date or company", () => {
    for (const feature of FEATURES) assert.doesNotMatch(feature, /near|state|remote|place|location|type|pay|salary|posted|company/i);
  });
});

describe("chanceOfGoodMatch", () => {
  const formula = { startingPoint: -2, weights: { ...zero, roleMatch: 4, resumeFitVsYourAverage: 1, levelTwoAbove: -3 } };

  it("is the logistic of the startingPoint plus each weight times its feature", () => {
    assert.equal(chanceOfGoodMatch(formula, zero), 1 / (1 + Math.exp(2)));
    assert.equal(chanceOfGoodMatch(formula, { ...zero, roleMatch: 0.5 }), 0.5);
    const p = chanceOfGoodMatch(formula, { ...zero, roleMatch: 1, resumeFitVsYourAverage: 0.5, levelTwoAbove: 1 });
    assert.ok(Math.abs(p - 1 / (1 + Math.exp(-(-2 + 4 + 0.5 - 3)))) < 1e-12);
  });

  it("rises with a feature whose weight is positive and falls with one whose weight is negative", () => {
    const at = (features: Partial<Record<Feature, number>>) => chanceOfGoodMatch(formula, { ...zero, ...features });
    assert.ok(at({ roleMatch: 0.9 }) > at({ roleMatch: 0.8 }));
    assert.ok(at({ roleMatch: 0.9, levelTwoAbove: 1 }) < at({ roleMatch: 0.9 }));
  });
});

describe("matchScore", () => {
  it("goes through each point of SCORE_CURVE, 0 below it and 100 above it", () => {
    for (const [evidence, score] of SCORE_CURVE) assert.equal(matchScore(evidence), score);
    assert.equal(matchScore(-20), MIN_SCORE);
    assert.equal(matchScore(20), MAX_SCORE);
  });

  it("climbs smoothly: no step of a hundredth of evidence moves it more than half a point", () => {
    const fine = Array.from({ length: 1201 }, (_, i) => -9 + i / 100);
    const exact = fine.map(curveScore);
    for (let i = 1; i < exact.length; i++) {
      const step = exact[i]! - exact[i - 1]!;
      assert.ok(step >= 0 && step <= 0.5, `${fine[i]}: ${step}`);
    }
  });

  it("scales a capped job into the range below its cap: graduation window 35", () => {
    assert.equal(matchScore(20, MATCH_FORMULA.windowCap), 35);
    assert.equal(matchScore(SCORE_CURVE[2]![0], MATCH_FORMULA.windowCap), 11); // 30 * 35 / 100, rounded
  });

  it("keeps jobs, capped or not, in the order of their evidence", () => {
    for (const cap of [MAX_SCORE, 35]) {
      const scores = EVIDENCE.map((evidence) => matchScore(evidence, cap));
      assert.ok(
        scores.every((s, i) => i === 0 || s >= scores[i - 1]!),
        scores.join(" "),
      );
    }
  });
});
