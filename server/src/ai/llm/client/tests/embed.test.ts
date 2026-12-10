import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runOnDemand } from "../gate.js";
import { EMBEDDING_DIMENSIONS, embedBatchSize, embedByBatch, embedContent } from "../embed.js";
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
describe("embedByBatch", () => {
  it("checks a paid-for batch again when a check fails, instead of abandoning it", async () => {
    const values = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => i / EMBEDDING_DIMENSIONS);
    const checks: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if ((init?.method ?? "GET") === "POST") return Response.json({ name: "batches/b1", metadata: { state: "BATCH_STATE_PENDING" } });
      checks.push(url);
      if (checks.length === 1) throw new TypeError("fetch failed");
      return Response.json({
        name: "batches/b1",
        metadata: {
          state: "BATCH_STATE_SUCCEEDED",
          output: { inlinedEmbedContentResponses: { inlinedResponses: [{ response: { embedding: { values } } }] } },
        },
      });
    }) as typeof fetch;
    const quiet = console.warn;
    console.warn = () => {};
    try {
      assert.deepEqual(await embedByBatch(["nurse"], 0), [values]);
    } finally {
      console.warn = quiet;
    }
    assert.equal(checks.length, 2);
  });
});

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
