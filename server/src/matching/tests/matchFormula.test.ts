import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FactCheck } from "../factChecks.js";
import {
  DEFAULT_MATCH_FORMULA,
  MAX_SCORE,
  MIN_SCORE,
  matchScore,
  readMatchFormula,
  unroundedScore,
  type MatchFormula,
} from "../matchFormula.js";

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
const unmet = (kind: "graduation" | "citizenship" | "credential", caps = true): FactCheck => ({
  level: null,
  unmet: [{ kind, blocker: "", caps }],
});
const CHECKS: FactCheck[] = [
  NONE,
  { level: "fits", unmet: [] },
  { level: "below", unmet: [] },
  { level: 1, unmet: [] },
  { level: 2, unmet: [] },
  { level: 4, unmet: [] },
  unmet("credential"),
  unmet("graduation"),
  unmet("citizenship"),
  unmet("citizenship", false),
  { level: "fits", unmet: [{ kind: "credential", blocker: "", caps: true }] },
];
const STEPS = Array.from({ length: 21 }, (_, i) => i / 20);

describe("matchScore", () => {
  it("stretches the weighted titleFit and resumeFit from 5 to 98", () => {
    assert.equal(score(1, 1), 98);
    assert.equal(score(0, 0), 5);
    assert.equal(score(1, 0), 61); // 5 + 93 * 0.6
    assert.equal(score(0.5, 0.5), 52); // 51.5
    assert.equal(score(0.75, 0.25), 56); // 5 + 93 * 0.55
  });

  it("grades a job only its ad found on its resumeFit alone", () => {
    assert.equal(score(0, 1), 42); // 5 + 93 * 0.4
    assert.equal(score(0, 0.5), 24);
  });

  it("follows the weights the formula is given", () => {
    const resumeHeavy = { ...FORMULA, titleWeight: 0.3, resumeWeight: 0.7 };
    assert.equal(score(1, 0, NONE, resumeHeavy), 33); // 5 + 93 * 0.3
    assert.equal(score(0, 1, NONE, resumeHeavy), 70);
  });

  it("L4: moves the score by the job's seniority after the blend", () => {
    assert.equal(score(0.5, 0.5, { level: "fits", unmet: [] }), 57); // 51.5 + 5
    assert.equal(score(0.5, 0.5, { level: 1, unmet: [] }), 42); // 51.5 - 10
    assert.equal(score(0.5, 0.5, { level: 2, unmet: [] }), 27);
    assert.equal(score(0.5, 0.5, { level: 3, unmet: [] }), 27);
    assert.equal(score(0.5, 0.5, { level: "below", unmet: [] }), 52);
  });

  it("L4: caps the score for a missing credential, and for a window or citizenship they show they don't meet", () => {
    assert.equal(score(1, 1, unmet("credential")), 40);
    assert.equal(score(1, 1, unmet("graduation")), 35);
    assert.equal(score(1, 1, unmet("citizenship")), 35);
    assert.equal(score(1, 1, unmet("citizenship", false)), 98);
    assert.equal(score(0.5, 0.5, unmet("credential")), 21, "scaled under the cap: 40 * 51.5 / 98");
    assert.equal(score(0.2, 0.2, unmet("credential")), 10, "40 * 23.6 / 98");
    assert.equal(score(1, 1, { level: "fits", unmet: [{ kind: "credential", blocker: "", caps: true }] }), 40, "after the level");
    const both: FactCheck = {
      level: null,
      unmet: [
        { kind: "credential", blocker: "", caps: true },
        { kind: "graduation", blocker: "", caps: true },
      ],
    };
    assert.equal(score(1, 1, both), 35, "the lowest cap");
  });

  it("L4: keeps capped jobs in the order their scores before the cap give, above the lowest score", () => {
    for (const kind of ["credential", "graduation", "citizenship"] as const) {
      let last = -1;
      for (const t of STEPS.filter((step) => step >= 0.1)) {
        const raw = unroundedScore(FORMULA, { titleFit: t, resumeFit: t }, unmet(kind));
        assert.ok(raw > last, `${kind} ${t}`);
        last = raw;
      }
    }
  });

  it("L5: keeps every score between 5 and 98, never 0 or 100", () => {
    assert.equal(score(1, 1, { level: "fits", unmet: [] }), MAX_SCORE);
    assert.equal(score(0, 0, { level: 4, unmet: [] }), MIN_SCORE);
    assert.equal(score(0.1, 0.1, { level: 2, unmet: [] }), MIN_SCORE);
    const formulas = [FORMULA, { ...FORMULA, titleWeight: 1, resumeWeight: 0 }, { ...FORMULA, titleWeight: 0, resumeWeight: 1 }];
    const caps = { ...FORMULA, credentialCap: 0, windowCap: 100, citizenshipCap: 3 };
    for (const formula of [...formulas, caps])
      for (const check of CHECKS)
        for (const t of STEPS)
          for (const r of STEPS) {
            const s = score(t, r, check, formula);
            assert.ok(s >= MIN_SCORE && s <= MAX_SCORE && Number.isInteger(s), `${t} ${r} ${JSON.stringify(check)}: ${s}`);
          }
  });

  it("L1: never lowers a score when the titleFit or resumeFit rises, all else equal", () => {
    for (const check of CHECKS)
      for (const t of STEPS)
        for (const r of STEPS) {
          const here = score(t, r, check);
          if (t < 1) assert.ok(score(t + 0.05, r, check) >= here, `title ${t} ${r}`);
          if (r < 1) assert.ok(score(t, r + 0.05, check) >= here, `resume ${t} ${r}`);
        }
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
