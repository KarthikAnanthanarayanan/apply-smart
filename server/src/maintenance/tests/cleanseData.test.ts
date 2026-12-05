import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { flagIntermediaries, forgetOldFeedback, normaliseCompanyNames } from "../cleanseData.js";

describe("flagIntermediaries", () => {
  it("flags agencies, unflags a company renamed since, and leaves the rest untouched", async () => {
    const sets: [string[], boolean][] = [];
    const result = await flagIntermediaries({
      load: async () => [
        { id: "a", name: "Pearl Recruitment Group", intermediary: false },
        { id: "b", name: "Jobgether", intermediary: true },
        { id: "c", name: "Bellroy", intermediary: true },
        { id: "d", name: "Canva", intermediary: false },
      ],
      set: async (ids, intermediary) => {
        sets.push([ids, intermediary]);
      },
    });
    assert.deepEqual(result, { flagged: 1, unflagged: 1 });
    assert.deepEqual(sets, [
      [["a"], true],
      [["c"], false],
    ]);
  });

  it("writes nothing when every flag is already right", async () => {
    let writes = 0;
    await flagIntermediaries({
      load: async () => [{ id: "a", name: "Canva", intermediary: false }],
      set: async () => {
        writes++;
      },
    });
    assert.equal(writes, 0);
  });
});

describe("normaliseCompanyNames", () => {
  it("renames every company with a legal form or bracketed region, and only those", async () => {
    const renames: [string, string][] = [];
    const renamed = await normaliseCompanyNames({
      load: async () => [
        { id: "a", name: "Cleanaway Waste Management Ltd", intermediary: false },
        { id: "b", name: "Tennis Australia", intermediary: false },
        { id: "c", name: "KPMG (Australia)", intermediary: false },
      ],
      rename: async (id, name) => {
        renames.push([id, name]);
        return null;
      },
    });
    assert.deepEqual(renames, [
      ["a", "Cleanaway Waste Management"],
      ["c", "KPMG"],
    ]);
    assert.deepEqual(renamed, ["Cleanaway Waste Management Ltd -> Cleanaway Waste Management", "KPMG (Australia) -> KPMG"]);
  });

  it("leaves out a rename that failed", async () => {
    const renamed = await normaliseCompanyNames({
      load: async () => [{ id: "a", name: "Acme Pty Ltd", intermediary: false }],
      rename: async () => "permission denied",
    });
    assert.deepEqual(renamed, []);
  });
});

describe("forgetOldFeedback", () => {
  it("deletes the feedback rows not updated in 90 days", async () => {
    const cutoffs: string[] = [];
    const deleted = await forgetOldFeedback(Date.parse("2026-12-05T03:00:00Z"), async (before) => {
      cutoffs.push(before);
      return 4;
    });
    assert.equal(deleted, 4);
    assert.deepEqual(cutoffs, ["2026-09-06T03:00:00.000Z"]);
  });
});
