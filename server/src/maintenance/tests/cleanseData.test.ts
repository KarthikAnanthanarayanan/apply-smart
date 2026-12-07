import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deleteFailingCompanies, forgetOldFeedback } from "../cleanseData.js";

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
