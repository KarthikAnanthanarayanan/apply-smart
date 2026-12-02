import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runOnDemand } from "../../ai/llm/client/gate.js";
import { checkBackgroundBudget } from "../../ai/llm/client/dailyQuota.js";
import { numberSettings } from "../../shared/env.js";
import { classifyWithGemini, requestClassification, unmatchedTitles } from "../classifyTitles.js";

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

describe("requestClassification", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("keeps the titles Gemini answered properly when another item in its answer is malformed", async () => {
    process.env.GEMINI_API_KEY ||= "test-key";
    process.env.GEMINI_MODEL ||= "test-model";
    const text = JSON.stringify([
      { t: 0, title: "Chef de Partie", l: ["chef"] },
      { t: 1, title: "Nurse" },
      { t: "2", title: "RN", l: ["nurse"] },
      { t: 3, title: "Associate", l: [] },
    ]);
    globalThis.fetch = (async () => Response.json({ candidates: [{ content: { parts: [{ text }] } }] })) as typeof fetch;
    const answers = await runOnDemand(() => requestClassification("rules", ["Chef de Partie", "Nurse", "RN", "Associate"]));
    assert.deepEqual(
      [...answers],
      [
        [0, ["chef"]],
        [3, []],
      ],
    );
  });

  it("drops an answer filed under another title's number, keeping the ones that name their own title", async () => {
    process.env.GEMINI_API_KEY ||= "test-key";
    process.env.GEMINI_MODEL ||= "test-model";
    const text = JSON.stringify([
      { t: 0, title: "Software Engineer", l: ["software developer"] },
      { t: 1, title: "Software Engineer", l: ["software developer"] },
      { t: 2, title: "maintenance officer | Daw Park", l: [] },
      { t: 7, title: "Welder", l: ["welder"] },
    ]);
    globalThis.fetch = (async () => Response.json({ candidates: [{ content: { parts: [{ text }] } }] })) as typeof fetch;
    const answers = await runOnDemand(() =>
      requestClassification("rules", ["Software Engineer", "Nurse", "Maintenance Officer - Daw Park"]),
    );
    assert.deepEqual(
      [...answers],
      [
        [0, ["software developer"]],
        [2, []],
      ],
    );
  });
});
