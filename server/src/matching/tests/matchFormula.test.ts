import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MATCH_FORMULA, FEATURES, MODEL, SCORE_CURVE, evidenceTotal, matchScore, type Feature } from "../matchFormula.js";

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

describe("evidenceTotal", () => {
  const formula = { startingPoint: -2, weights: { ...zero, roleMatch: 4, resumeFitVsYourAverage: 1, notYourLevel: -3 } };

  it("is the startingPoint plus each weight times its feature", () => {
    assert.equal(evidenceTotal(formula, zero), -2);
    assert.equal(evidenceTotal(formula, { ...zero, roleMatch: 0.5 }), 0);
    assert.equal(evidenceTotal(formula, { ...zero, roleMatch: 1, resumeFitVsYourAverage: 0.5, notYourLevel: 1 }), -2 + 4 + 0.5 - 3);
  });
});

describe("matchScore", () => {
  it("goes through each point of SCORE_CURVE, 0 below it and 100 above it", () => {
    for (const [evidence, score] of SCORE_CURVE) assert.equal(matchScore(evidence), score);
    assert.equal(matchScore(-20), 0);
    assert.equal(matchScore(20), 100);
  });

  it("climbs smoothly: no step of a hundredth of evidence moves it more than a point", () => {
    const fine = Array.from({ length: 1201 }, (_, i) => -9 + i / 100);
    const exact = fine.map(matchScore);
    for (let i = 1; i < exact.length; i++) {
      const step = exact[i]! - exact[i - 1]!;
      assert.ok(step >= 0 && step <= 1, `${fine[i]}: ${step}`);
    }
  });

  it("keeps jobs in the order of their evidence", () => {
    const scores = EVIDENCE.map((evidence) => matchScore(evidence));
    assert.ok(
      scores.every((s, i) => i === 0 || s >= scores[i - 1]!),
      scores.join(" "),
    );
  });
});
