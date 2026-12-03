import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runOnDemand } from "../gate.js";
import { embedBatchSize, embedContent } from "../embed.js";
import { generateContent } from "../generate.js";
import { GeminiDailyQuotaError } from "../errors.js";

process.env.GEMINI_API_KEY ||= "test-key";
process.env.GEMINI_MODEL ||= "test-model";

const answer = () => Response.json({ candidates: [{ content: { parts: [{ text: "[]" }] } }] });
// A 429 as Gemini sends it, naming the quota that was hit.
const tooMany = (quotaId: string) =>
  new Response(
    JSON.stringify({
      error: {
        code: 429,
        details: [{ violations: [{ quotaId }] }, { retryDelay: "0s" }],
      },
    }),
    {
      status: 429,
    },
  );
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("embedBatchSize", () => {
  it("sends embeddings in Gemini's largest batch, 100, in the background too", async () => {
    assert.equal(embedBatchSize(), 100);
    assert.equal(await runOnDemand(async () => embedBatchSize()), 100);
  });
});

// Runs last: the client remembers a used-up quota for the rest of the day.
describe("daily quota", () => {
  it("stops embedding for the day after a daily 429, without retrying, and leaves generation working", async () => {
    let embedCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (!String(input).includes("Embed")) return answer();
      embedCalls++;
      return tooMany("EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier");
    }) as typeof fetch;
    await assert.rejects(embedContent(["nurse"]), (err) => err instanceof GeminiDailyQuotaError && err.work === "embedding");
    assert.equal(embedCalls, 1);
    await assert.rejects(embedContent(["doctor"]), GeminiDailyQuotaError);
    assert.equal(embedCalls, 1); // the second call never reached Gemini
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
  });
});
