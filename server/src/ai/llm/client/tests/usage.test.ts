import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runOnDemand } from "../gate.js";
import { generateContent } from "../generate.js";
import { generationRequestsByStep, runAsStep } from "../usage.js";

process.env.GEMINI_API_KEY ||= "test-key";
process.env.GEMINI_MODEL ||= "test-model";

const answer = () => Response.json({ candidates: [{ content: { parts: [{ text: "[]" }] } }] });
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("generation request counts", () => {
  it("counts every request sent under its step, retries included, and on-demand requests apart", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return calls === 1 ? new Response("busy", { status: 503, headers: { "retry-after": "0" } }) : answer();
    }) as typeof fetch;

    await runAsStep("tag-job-titles", () => generateContent({ contents: "hi" }));
    await runAsStep("score-matches", () => generateContent({ contents: "hi" }));
    await runAsStep("score-matches", () => runOnDemand(() => generateContent({ contents: "hi" })));
    await generateContent({ contents: "hi" });

    assert.deepEqual(
      generationRequestsByStep(),
      new Map([
        ["tag-job-titles", 2], // the 503 and its retry
        ["score-matches", 1],
        ["on demand", 1],
        ["other background", 1],
      ]),
    );
  });
});
