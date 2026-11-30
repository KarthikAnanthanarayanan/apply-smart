import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runOnDemand } from "./priority.js";
import {
  embedContent,
  generateContent,
  GeminiDailyQuotaError,
  embedBatchSize,
  hasRoom,
  isDailyQuota,
  nextQuotaReset,
  retryAfterMs,
  retryDelayMs,
  usableLimit,
} from "./client.js";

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

  it("abandons a request Gemini never answers, freeing its slot for the next one", async () => {
    process.env.GEMINI_REQUEST_TIMEOUT_MS = "50";
    try {
      globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
        )) as typeof fetch;
      // More than every slot at once: each must give up rather than wait forever.
      const results = await Promise.allSettled(
        [1, 2, 3, 4].map(() => runOnDemand(() => generateContent({ contents: "hi" }))),
      );
      assert.deepEqual(results.map((r) => r.status), ["rejected", "rejected", "rejected", "rejected"]);
      globalThis.fetch = (async () => ok()) as typeof fetch;
      assert.equal((await runOnDemand(() => generateContent({ contents: "hi" }))).text, "[]");
    } finally {
      delete process.env.GEMINI_REQUEST_TIMEOUT_MS;
    }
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

// A 429 body as Gemini sends it, naming the quota that was hit.
function quotaBody(quotaId: string): string {
  return JSON.stringify({
    error: {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      details: [
        { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId, quotaValue: "1000" }] },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "0s" },
      ],
    },
  });
}
const tooMany = (quotaId: string) =>
  new Response(quotaBody(quotaId), { status: 429, headers: { "content-type": "application/json" } });

describe("per-minute pacing", () => {
  it("keeps a share of each limit for requests a user is waiting on", () => {
    assert.equal(usableLimit(15, true), 15);
    assert.equal(usableLimit(15, false), 12);
    assert.equal(usableLimit(100, false), 80);
    assert.equal(usableLimit(1, false), 1);
  });

  it("sends background embeddings in batches within the background share", async () => {
    assert.equal(embedBatchSize(), 80);
    assert.equal(await runOnDemand(async () => embedBatchSize()), 100);
  });

  it("counts only the last minute, and always lets a request into an empty window", () => {
    const now = 1_000_000;
    const window = [
      { at: now - 61_000, count: 50 },
      { at: now - 30_000, count: 10 },
    ];
    assert.equal(hasRoom(window, now, 2, 12), true);
    assert.equal(hasRoom(window, now, 3, 12), false);
    assert.equal(hasRoom([], now, 100, 80), true);
  });
});

describe("isDailyQuota", () => {
  it("tells a daily quota from a per-minute one by its quotaId", () => {
    assert.equal(isDailyQuota(quotaBody("GenerateRequestsPerDayPerProjectPerModel-FreeTier")), true);
    assert.equal(isDailyQuota(quotaBody("EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier")), true);
    assert.equal(isDailyQuota(quotaBody("GenerateRequestsPerMinutePerProjectPerModel-FreeTier")), false);
  });

  it("ignores PerDay anywhere but a quotaId", () => {
    assert.equal(isDailyQuota(JSON.stringify({ error: { message: "PerDay" } })), false);
    assert.equal(isDailyQuota("PerDay, not JSON"), false);
  });
});

describe("nextQuotaReset", () => {
  it("is the next midnight in Pacific time", () => {
    // 03:42 PST is 11:42 UTC; the next midnight PST is 08:00 UTC the day after.
    assert.equal(
      new Date(nextQuotaReset(Date.parse("2026-11-30T11:42:05.250Z"))).toISOString(),
      "2026-12-01T08:00:00.000Z",
    );
    // 23:59 PDT is 06:59 UTC; midnight PDT is 07:00 UTC.
    assert.equal(
      new Date(nextQuotaReset(Date.parse("2026-07-01T06:59:00Z"))).toISOString(),
      "2026-07-01T07:00:00.000Z",
    );
  });

  it("is still midnight on the days daylight saving starts and ends", () => {
    // Daylight saving ends on 1 November 2026: 00:30 PDT that day; the next midnight is in PST.
    assert.equal(new Date(nextQuotaReset(Date.parse("2026-11-01T07:30:00Z"))).toISOString(), "2026-11-02T08:00:00.000Z");
    // It starts on 8 March 2026: 00:30 PST that day; the next midnight is in PDT.
    assert.equal(new Date(nextQuotaReset(Date.parse("2026-03-08T08:30:00Z"))).toISOString(), "2026-03-09T07:00:00.000Z");
  });
});

describe("background embedding budget", () => {
  it("stops background embedding at its daily budget but still embeds on demand", async () => {
    process.env.GEMINI_EMBED_BACKGROUND_TEXTS_PER_DAY = "3";
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ embeddings: [{ values: new Array(768).fill(0) }, { values: new Array(768).fill(0) }] }), {
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      await embedContent(["a", "b"]);
      await assert.rejects(embedContent(["c", "d"]), GeminiDailyQuotaError);
      assert.equal(calls, 1);
      assert.equal((await runOnDemand(() => embedContent(["e", "f"]))).length, 2);
      assert.equal(calls, 2);
    } finally {
      delete process.env.GEMINI_EMBED_BACKGROUND_TEXTS_PER_DAY;
    }
  });
});

// These run last: the client remembers a used-up quota for the rest of the day.
describe("daily quota", () => {
  const embedding = () =>
    new Response(JSON.stringify({ embeddings: [{ values: new Array(768).fill(0) }] }), {
      headers: { "content-type": "application/json" },
    });
  const answer = () =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "[]" }] } }] }), {
      headers: { "content-type": "application/json" },
    });

  it("retries a per-minute 429", async () => {
    const statuses: number[] = [];
    globalThis.fetch = (async () => {
      const res = statuses.length === 0 ? tooMany("GenerateRequestsPerMinutePerProjectPerModel-FreeTier") : answer();
      statuses.push(res.status);
      return res;
    }) as typeof fetch;
    await generateContent({ contents: "hi" });
    assert.deepEqual(statuses, [429, 200]);
  });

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

  it("stops generation for the day after a daily 429", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return calls === 1 ? tooMany("GenerateRequestsPerDayPerProjectPerModel-FreeTier") : embedding();
    }) as typeof fetch;
    await assert.rejects(generateContent({ contents: "hi" }), (err) => err instanceof GeminiDailyQuotaError && err.work === "generation");
    await assert.rejects(generateContent({ contents: "again" }), GeminiDailyQuotaError);
    assert.equal(calls, 1);
  });
});
