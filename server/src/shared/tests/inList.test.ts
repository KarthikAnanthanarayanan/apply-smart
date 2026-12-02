import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inList, inListBatches } from "../../../../database/queries/inList.js";

describe("inList", () => {
  it("quotes every value and escapes the double quotes and backslashes in it", () => {
    assert.equal(
      inList(['"lead engineer - melbourne, vic"', "housekeeper\\cleaner", "nurse"]),
      String.raw`("\"lead engineer - melbourne, vic\"","housekeeper\\cleaner","nurse")`,
    );
  });
});

describe("inListBatches", () => {
  it("keeps every value, in order, in batches of at most 100", () => {
    const values = Array.from({ length: 250 }, (_, i) => `t${i}`);
    const batches = inListBatches(values);
    assert.deepEqual(
      batches.map((b) => b.length),
      [100, 100, 50],
    );
    assert.deepEqual(batches.flat(), values);
  });

  it("starts a new batch before the encoded list gets long enough for the request to be refused", () => {
    // 100 Workday job ids of 170 characters came to about 19 KB of URL.
    const ids = Array.from({ length: 100 }, (_, i) => `/job/Sydney-NSW-Australia/${"Senior-Engineer-".repeat(9)}_JR${i}`);
    const batches = inListBatches(ids);
    assert.ok(batches.length > 1);
    for (const batch of batches) assert.ok(encodeURIComponent(inList(batch)).length <= 4_000);
    assert.deepEqual(batches.flat(), ids);
  });

  it("sends a value longer than the limit on its own", () => {
    assert.deepEqual(inListBatches(["a", "x".repeat(5_000), "b"]), [["a"], ["x".repeat(5_000)], ["b"]]);
  });
});
