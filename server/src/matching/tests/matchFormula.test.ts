import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MATCH_FORMULA,
  FEATURES,
  MAX_SCORE,
  MIN_SCORE,
  MODEL,
  SCORE_SHIFT,
  SCORE_STRETCH,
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
  it("is 100 × logistic(SCORE_STRETCH × evidence + SCORE_SHIFT), rounded, never 0 or 100", () => {
    assert.equal(matchScore(0), Math.round(100 / (1 + Math.exp(-SCORE_SHIFT))));
    assert.equal(matchScore(-SCORE_SHIFT / SCORE_STRETCH), 50);
    assert.equal(matchScore(-20), MIN_SCORE);
    assert.equal(matchScore(20), MAX_SCORE);
    for (const evidence of EVIDENCE) {
      const score = matchScore(evidence);
      assert.ok(score >= MIN_SCORE && score <= MAX_SCORE, `${evidence}: ${score}`);
    }
  });

  it("scales a capped job into the range below its cap, after the stretch: graduation window 35", () => {
    assert.equal(matchScore(20, MATCH_FORMULA.windowCap), 35);
    assert.equal(matchScore(-SCORE_SHIFT / SCORE_STRETCH, MATCH_FORMULA.windowCap), 18); // 50 * 35 / 99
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
