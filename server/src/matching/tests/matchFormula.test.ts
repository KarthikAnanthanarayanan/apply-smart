import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FactCheck } from "../factChecks.js";
import {
  DEFAULT_MATCH_FORMULA,
  FEATURES,
  MAX_SCORE,
  MIN_SCORE,
  matchScore,
  probability,
  readMatchFormula,
  type Feature,
} from "../matchFormula.js";

const NONE: FactCheck = { level: null, unmet: [] };
const unmet = (kind: "graduation" | "citizenship" | "credential", caps = true): FactCheck => ({
  level: null,
  unmet: [{ kind, blocker: "", caps }],
});
const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
const STEPS = Array.from({ length: 101 }, (_, i) => i / 100);

describe("readMatchFormula", () => {
  it("is the defaults without a setting", () => {
    assert.equal(readMatchFormula(null), DEFAULT_MATCH_FORMULA);
    assert.equal(readMatchFormula(undefined), DEFAULT_MATCH_FORMULA);
  });

  it("takes the setting's values over the defaults, and what retraining recorded isn't part of the formula", () => {
    const weights = { ...zero, roleMatch: 10 };
    const formula = readMatchFormula({ intercept: -5, weights, minYours: 300, trained: { at: "2026-12-04", validate: 0.2 } });
    assert.deepEqual(formula, { ...DEFAULT_MATCH_FORMULA, intercept: -5, weights, minYours: 300 });
  });

  it("ignores a setting that isn't a valid override, such as the formula before the model, or weights missing one", () => {
    const warn = console.warn;
    const warned: unknown[] = [];
    console.warn = (...args: unknown[]) => warned.push(args);
    try {
      assert.equal(readMatchFormula({ margin: 0.1, floor: 0.8, titleWeight: 0.6, resumeWeight: 0.4 }), DEFAULT_MATCH_FORMULA);
      const { fitZ: _, ...missing } = DEFAULT_MATCH_FORMULA.weights;
      assert.equal(readMatchFormula({ weights: missing }), DEFAULT_MATCH_FORMULA);
      assert.equal(readMatchFormula({ minYours: -1 }), DEFAULT_MATCH_FORMULA);
    } finally {
      console.warn = warn;
    }
    assert.equal(warned.length, 3);
  });

  it("reads its own defaults back as they are", () => {
    assert.deepEqual(readMatchFormula(JSON.parse(JSON.stringify(DEFAULT_MATCH_FORMULA))), DEFAULT_MATCH_FORMULA);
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
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0.73, NONE), 73);
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0.734, NONE), 73);
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0, NONE), MIN_SCORE);
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0.004, NONE), MIN_SCORE);
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 1, NONE), MAX_SCORE);
    for (const p of STEPS) {
      const score = matchScore(DEFAULT_MATCH_FORMULA, p, NONE);
      assert.ok(score >= MIN_SCORE && score <= MAX_SCORE, `${p}: ${score}`);
    }
  });

  it("isn't moved by the job's level: that's in p already", () => {
    for (const level of ["fits", "below", 1, 3] as const) assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0.73, { level, unmet: [] }), 73);
  });

  it("scales a capped job into the range below its cap: credential 40, graduation window 35, citizenship 35", () => {
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0.9, unmet("credential")), 36); // 90 * 40 / 99
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0.9, unmet("graduation")), 32); // 90 * 35 / 99
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0.9, unmet("citizenship")), 32);
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 1, unmet("credential")), 40);
    assert.equal(matchScore({ ...DEFAULT_MATCH_FORMULA, credentialCap: 60 }, 1, unmet("credential")), 60);
  });

  it("caps at the lowest of several, and not for a requirement only unknown", () => {
    const both: FactCheck = {
      level: null,
      unmet: [
        { kind: "credential", blocker: "", caps: true },
        { kind: "citizenship", blocker: "", caps: true },
      ],
    };
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 1, both), 35);
    assert.equal(matchScore(DEFAULT_MATCH_FORMULA, 0.9, unmet("citizenship", false)), 90);
  });

  it("keeps capped jobs in the order of their p", () => {
    for (const check of [NONE, unmet("credential"), unmet("graduation")]) {
      const scores = STEPS.map((p) => matchScore(DEFAULT_MATCH_FORMULA, p, check));
      assert.ok(
        scores.every((s, i) => i === 0 || s >= scores[i - 1]!),
        scores.join(" "),
      );
    }
  });
});
