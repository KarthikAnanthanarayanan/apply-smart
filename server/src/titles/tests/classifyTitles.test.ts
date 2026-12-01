import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { unmatchedTitles } from "../classifyTitles.js";

describe("unmatchedTitles", () => {
  const batch = ["chef", "nurse", "zookeeper", "barista"];

  it("records only the titles Gemini answered for without a standard title", () => {
    // Gemini answered chef (matched) and zookeeper (nothing), and left nurse and barista out of its answer.
    const answers = new Map([
      [0, ["Cook"]],
      [2, []],
    ]);
    const mapping = new Map([["chef", ["id-cook"]]]);
    assert.deepEqual(unmatchedTitles(batch, answers, mapping), ["zookeeper"]);
  });

  it("records nothing when Gemini answers with an empty list", () => {
    assert.deepEqual(unmatchedTitles(batch, new Map(), new Map()), []);
  });
});
