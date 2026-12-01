import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkBackgroundBudget } from "../../ai/gemini/client/dailyQuota.js";
import { numberSettings } from "../../shared/env.js";
import { classifyWithGemini, unmatchedTitles } from "../classifyTitles.js";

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

describe("classifyWithGemini", () => {
  it("leaves every title for the next run, without an error, once background generation is used up", async () => {
    const budget = numberSettings.geminiGenerateBackgroundRequestsPerDay();
    checkBackgroundBudget("generation", budget, budget);
    const errors: string[] = [];
    const log = console.log;
    const logged: string[] = [];
    console.log = (line: string) => void logged.push(line);
    try {
      assert.deepEqual(await classifyWithGemini(["chef", "nurse"], errors), new Map());
    } finally {
      console.log = log;
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(logged, ["Generation is used up for the day: 2 titles wait for Gemini until the next run"]);
  });
});
