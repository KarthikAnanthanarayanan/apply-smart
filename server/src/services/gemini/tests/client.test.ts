import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { generateContent, retryAfterMs, retryDelayMs } from "../client.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("retryAfterMs", () => {
  it("reads Retry-After in seconds or as a date", () => {
    assert.equal(retryAfterMs("7", ""), 7000);
    assert.equal(retryAfterMs("Thu, 01 Jan 2026 00:00:10 GMT", "", Date.parse("2026-01-01T00:00:00Z")), 10_000);
  });

  it("falls back to Gemini's retryDelay in the error body", () => {
    const body = JSON.stringify({ error: { code: 429, details: [{ retryDelay: "23s" }] } });
    assert.equal(retryAfterMs(null, body), 23_000);
    assert.equal(retryAfterMs(null, "{}"), null);
  });
});

describe("retryDelayMs", () => {
  it("doubles each attempt and never waits less than asked", () => {
    assert.ok(retryDelayMs(1, null) >= 2000 && retryDelayMs(1, null) <= 2500);
    assert.ok(retryDelayMs(3, null) >= 8000);
    assert.equal(retryDelayMs(1, 30_000), 30_000);
    assert.equal(retryDelayMs(1, 60 * 60_000), 5 * 60_000);
  });
});

describe("generateContent", () => {
  process.env.GEMINI_API_KEY ||= "test-key";
  process.env.GEMINI_MODEL ||= "test-model";
  const ok = () =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "[]" }] } }] }), {
      headers: { "content-type": "application/json" },
    });

  it("retries a 503 and returns the answer", async () => {
    const statuses: number[] = [];
    globalThis.fetch = (async () => {
      const res = statuses.length === 0 ? new Response("overloaded", { status: 503, headers: { "retry-after": "0" } }) : ok();
      statuses.push(res.status);
      return res;
    }) as typeof fetch;
    const response = await generateContent({ contents: "hi" });
    assert.equal(response.text, "[]");
    assert.deepEqual(statuses, [503, 200]);
  });

  it("doesn't retry other errors", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { code: 400, message: "bad" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    await assert.rejects(generateContent({ contents: "hi" }));
    assert.equal(calls, 1);
  });
});
