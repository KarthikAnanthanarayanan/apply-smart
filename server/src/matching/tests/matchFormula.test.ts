import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FactCheck } from "../factChecks.js";
import { DEFAULT_MATCH_FORMULA, matchScore, readMatchFormula, type MatchFormula } from "../matchFormula.js";

// Fixed weights and adjustments, so the cases below don't move when the formula is calibrated again.
const FORMULA: MatchFormula = {
  ...DEFAULT_MATCH_FORMULA,
  titleWeight: 0.6,
  resumeWeight: 0.4,
  levelFits: 5,
  levelOneAbove: -10,
  levelTwoAbove: -25,
  credentialCap: 40,
  windowCap: 35,
  citizenshipCap: 35,
};
const NONE: FactCheck = { level: null, unmet: [] };
const score = (titleFit: number, resumeFit: number, check: FactCheck = NONE, formula = FORMULA) =>
  matchScore(formula, { titleFit, resumeFit }, check);

describe("matchScore", () => {
  it("is 100 times the weighted titleFit and resumeFit", () => {
    assert.equal(score(1, 1), 100);
    assert.equal(score(0, 0), 0);
    assert.equal(score(1, 0), 60);
    assert.equal(score(0.5, 0.5), 50);
    assert.equal(score(0.75, 0.25), 55);
  });

  it("grades a job only its ad found (titleFit 0) on its resumeFit alone", () => {
    assert.equal(score(0, 1), 40);
    assert.equal(score(0, 0.5), 20);
  });

  it("rounds to a whole score", () => {
    assert.equal(score(1 / 3, 1 / 3), 33);
    assert.equal(score(0.5, 0.5125), 51); // 50.5
  });

  it("follows the weights the formula is given", () => {
    const resumeHeavy = { ...FORMULA, titleWeight: 0.3, resumeWeight: 0.7 };
    assert.equal(score(1, 0, NONE, resumeHeavy), 30);
    assert.equal(score(0, 1, NONE, resumeHeavy), 70);
  });

  it("moves the score by the job's seniority against the user's level, within 0 to 100", () => {
    assert.equal(score(0.5, 0.5, { level: "fits", unmet: [] }), 55);
    assert.equal(score(0.5, 0.5, { level: 1, unmet: [] }), 40);
    assert.equal(score(0.5, 0.5, { level: 2, unmet: [] }), 25);
    assert.equal(score(0.5, 0.5, { level: 3, unmet: [] }), 25);
    assert.equal(score(0.5, 0.5, { level: "below", unmet: [] }), 50);
    assert.equal(score(1, 1, { level: "fits", unmet: [] }), 100);
    assert.equal(score(0.1, 0.1, { level: 2, unmet: [] }), 0);
  });

  it("caps the score for a missing credential, and for a window or citizenship they show they don't meet", () => {
    const unmet = (kind: "graduation" | "citizenship" | "credential", caps = true): FactCheck => ({
      level: null,
      unmet: [{ kind, blocker: "", caps }],
    });
    assert.equal(score(1, 1, unmet("credential")), 40);
    assert.equal(score(1, 1, unmet("graduation")), 35);
    assert.equal(score(1, 1, unmet("citizenship")), 35);
    assert.equal(score(1, 1, unmet("citizenship", false)), 100);
    assert.equal(score(0.2, 0.2, unmet("credential")), 20);
  });

  it("caps after the level adjustment", () => {
    assert.equal(score(1, 1, { level: "fits", unmet: [{ kind: "credential", blocker: "", caps: true }] }), 40);
  });
});

describe("readMatchFormula", () => {
  it("takes the setting's values over the defaults", () => {
    const setting = { margin: 0.05, floor: 0.8, titleWeight: 0.7, resumeWeight: 0.3, resumePct: 5, topN: 100 };
    assert.deepEqual(readMatchFormula(setting), { ...DEFAULT_MATCH_FORMULA, ...setting });
    assert.equal(readMatchFormula(null), DEFAULT_MATCH_FORMULA);
  });

  it("uses the defaults for a setting that isn't a valid override, or whose weights don't add up to 1", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.equal(readMatchFormula({ titleWieght: 0.5 }), DEFAULT_MATCH_FORMULA);
      assert.equal(readMatchFormula({ profileWeight: 0.5 }), DEFAULT_MATCH_FORMULA, "the old formula's weight");
      assert.equal(readMatchFormula({ ceiling: 0.9 }), DEFAULT_MATCH_FORMULA, "the old formula's ceiling");
      assert.equal(readMatchFormula({ titleWeight: 0.7, resumeWeight: 0.4 }), DEFAULT_MATCH_FORMULA);
      assert.equal(readMatchFormula({ topN: 2.5 }), DEFAULT_MATCH_FORMULA);
      assert.equal(readMatchFormula({ resumePct: 0 }), DEFAULT_MATCH_FORMULA);
      assert.equal(readMatchFormula("0.6"), DEFAULT_MATCH_FORMULA);
    } finally {
      console.warn = warn;
    }
  });

  it("has default weights that add up to 1", () => {
    assert.ok(Math.abs(DEFAULT_MATCH_FORMULA.titleWeight + DEFAULT_MATCH_FORMULA.resumeWeight - 1) < 1e-9);
  });
});
