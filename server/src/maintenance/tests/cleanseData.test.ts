import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { flagIntermediaries } from "../cleanseData.js";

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
