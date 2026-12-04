import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FactCheck } from "../factChecks.js";
import { DEFAULT_MATCH_FORMULA, matchScore, readMatchFormula } from "../matchFormula.js";

const NONE: FactCheck = { level: null, unmet: [] };
const score = (titleFit: number, profileFit: number | null, check: FactCheck = NONE) =>
  matchScore(DEFAULT_MATCH_FORMULA, { titleFit, profileFit }, check);

describe("matchScore", () => {
  it("places the weighted fit between the floor and the ceiling", () => {
    assert.equal(score(0.55, 0.55), 0);
    assert.equal(score(0.9, 0.9), 100);
    assert.equal(score(0.9, 0.8), 89);
    assert.equal(score(0.4, 0.3), 0);
    assert.equal(score(1, 1), 100);
  });

  it("grades a job whose ad has no embedding on its title alone", () => {
    assert.equal(score(0.8, null), 71);
  });

  it("moves the score by the job's seniority against the user's level", () => {
    assert.equal(score(0.8, 0.8, { level: "fits", unmet: [] }), 76);
    assert.equal(score(0.8, 0.8, { level: 1, unmet: [] }), 61);
    assert.equal(score(0.8, 0.8, { level: 3, unmet: [] }), 46);
    assert.equal(score(0.8, 0.8, { level: "below", unmet: [] }), 71);
    assert.equal(score(0.9, 0.9, { level: "fits", unmet: [] }), 100);
    assert.equal(score(0.56, 0.56, { level: 2, unmet: [] }), 0);
  });

  it("caps the score for a missing credential, and for a window or citizenship they show they don't meet", () => {
    const unmet = (kind: "graduation" | "citizenship" | "credential", caps = true) => ({
      level: null,
      unmet: [{ kind, blocker: "", caps }],
    });
    assert.equal(score(0.9, 0.9, unmet("credential")), 40);
    assert.equal(score(0.9, 0.9, unmet("graduation")), 35);
    assert.equal(score(0.9, 0.9, unmet("citizenship")), 35);
    assert.equal(score(0.9, 0.9, unmet("citizenship", false)), 100);
    assert.equal(score(0.6, 0.6, unmet("credential")), 14);
  });
});

describe("readMatchFormula", () => {
  it("takes the setting's values over the defaults", () => {
    assert.deepEqual(readMatchFormula({ titleWeight: 0.5, profileWeight: 0.5 }), {
      ...DEFAULT_MATCH_FORMULA,
      titleWeight: 0.5,
      profileWeight: 0.5,
    });
    assert.equal(readMatchFormula(null), DEFAULT_MATCH_FORMULA);
  });

  it("uses the defaults for a setting that isn't a valid override", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.equal(readMatchFormula({ titleWieght: 0.5 }), DEFAULT_MATCH_FORMULA);
      assert.equal(readMatchFormula({ floor: 0.9, ceiling: 0.5 }), DEFAULT_MATCH_FORMULA);
      assert.equal(readMatchFormula("0.6"), DEFAULT_MATCH_FORMULA);
    } finally {
      console.warn = warn;
    }
  });
});
