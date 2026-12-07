import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deleteFailingCompanies, forgetOldFeedback, normaliseCompanyNames } from "../cleanseData.js";

describe("normaliseCompanyNames", () => {
  it("renames every company with a legal form or bracketed region, and only those", async () => {
    const renames: [string, string][] = [];
    const renamed = await normaliseCompanyNames({
      load: async () => [
        { id: "a", name: "Cleanaway Waste Management Ltd" },
        { id: "b", name: "Tennis Australia" },
        { id: "c", name: "KPMG (Australia)" },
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
      load: async () => [{ id: "a", name: "Acme Pty Ltd" }],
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

describe("deleteFailingCompanies", () => {
  it("deletes the companies whose fetch failed 3 nights in a row", async () => {
    const thresholds: number[] = [];
    const deleted = await deleteFailingCompanies(async (minFailures) => {
      thresholds.push(minFailures);
      return [{ job_board: "greenhouse", company_board_id: "acme" }];
    });
    assert.deepEqual(deleted, [{ job_board: "greenhouse", company_board_id: "acme" }]);
    assert.deepEqual(thresholds, [3]);
  });
});
