import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import {
  MATCH_FORMULA,
  FEATURES,
  MAX_SCORE,
  MIN_SCORE,
  formulaWith,
  matchScore,
  probability,
  weightsFile,
  type Feature,
} from "../matchFormula.js";
import { MODEL } from "../weights.js";

const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
const STEPS = Array.from({ length: 101 }, (_, i) => i / 100);

describe("formulaWith", () => {
  it("is the trained model with a formula file's values over it", () => {
    const weights = { ...zero, roleMatch: 10 };
    assert.deepEqual(formulaWith({ intercept: -5, weights, minYours: 300 }), { ...MATCH_FORMULA, intercept: -5, weights, minYours: 300 });
    assert.deepEqual(formulaWith({}), MATCH_FORMULA);
  });

  it("refuses a file that isn't a formula, such as weights missing one", () => {
    const { fitZ: _, ...missing } = MATCH_FORMULA.weights;
    assert.throws(() => formulaWith({ weights: missing }));
    assert.throws(() => formulaWith({ minYours: -1 }));
    assert.throws(() => formulaWith({ margin: 0.1 }));
  });
});

describe("the trained model", () => {
  it("is weights.ts's, with every feature weighted", () => {
    assert.equal(MATCH_FORMULA.intercept, MODEL.intercept);
    assert.deepEqual(Object.keys(MATCH_FORMULA.weights).sort(), [...FEATURES].sort());
    assert.ok(Number.isInteger(MODEL.version) && /^\d{4}-\d{2}-\d{2}$/.test(MODEL.trained));
  });

  it("is weights.ts as retraining writes it, so a retrain changes only the model", () => {
    const file = readFileSync(new URL("../weights.ts", import.meta.url), "utf8");
    const comments = file.split("\n").filter((line) => line.startsWith("//"));
    const about = comments
      .slice(comments.findIndex((line) => line.startsWith("// Version ")))
      .map((line) => line.slice(3))
      .join(" ")
      .replace(/^Version \d+, trained \S+: /, "");
    assert.equal(weightsFile(MODEL, about), file);
  });
});

describe("probability", () => {
  const formula = { intercept: -2, weights: { ...zero, roleMatch: 4, fitZ: 1, levelTwoAbove: -3 } };

  it("is the logistic of the intercept plus each weight times its feature", () => {
    assert.equal(probability(formula, zero), 1 / (1 + Math.exp(2)));
    assert.equal(probability(formula, { ...zero, roleMatch: 0.5 }), 0.5);
    const p = probability(formula, { ...zero, roleMatch: 1, fitZ: 0.5, levelTwoAbove: 1 });
    assert.ok(Math.abs(p - 1 / (1 + Math.exp(-(-2 + 4 + 0.5 - 3)))) < 1e-12);
  });

  it("rises with a feature whose weight is positive and falls with one whose weight is negative", () => {
    const at = (features: Partial<Record<Feature, number>>) => probability(formula, { ...zero, ...features });
    assert.ok(at({ roleMatch: 0.9 }) > at({ roleMatch: 0.8 }));
    assert.ok(at({ roleMatch: 0.9, levelTwoAbove: 1 }) < at({ roleMatch: 0.9 }));
  });
});

describe("matchScore", () => {
  it("is 100p, rounded, never 0 or 100", () => {
    assert.equal(matchScore(0.73), 73);
    assert.equal(matchScore(0.734), 73);
    assert.equal(matchScore(0), MIN_SCORE);
    assert.equal(matchScore(0.004), MIN_SCORE);
    assert.equal(matchScore(1), MAX_SCORE);
    for (const p of STEPS) {
      const score = matchScore(p);
      assert.ok(score >= MIN_SCORE && score <= MAX_SCORE, `${p}: ${score}`);
    }
  });

  it("scales a capped job into the range below its cap: credential 40, graduation window 35", () => {
    assert.equal(matchScore(0.9, MATCH_FORMULA.credentialCap), 36); // 90 * 40 / 99
    assert.equal(matchScore(0.9, MATCH_FORMULA.windowCap), 32); // 90 * 35 / 99
    assert.equal(matchScore(1, 40), 40);
    assert.equal(matchScore(1, 60), 60);
  });

  it("keeps capped jobs in the order of their p", () => {
    for (const cap of [MAX_SCORE, 40, 35]) {
      const scores = STEPS.map((p) => matchScore(p, cap));
      assert.ok(
        scores.every((s, i) => i === 0 || s >= scores[i - 1]!),
        scores.join(" "),
      );
    }
  });
});
