import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runOnDemand } from "../gate.js";
import { generateContent, generationPausedUntil } from "../generate.js";
import { GeminiDailyQuotaError } from "../errors.js";

process.env.GEMINI_API_KEY ||= "test-key";
process.env.GEMINI_MODEL ||= "test-model";

const answer = () =>
  Response.json({ candidates: [{ content: { parts: [{ text: "[]" }] } }] });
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

describe("generateContent", () => {
  it("abandons a request Gemini never answers, freeing its slot for the next one", async () => {
    process.env.GEMINI_REQUEST_TIMEOUT_MS = "50";
    try {
      globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          ),
        )) as typeof fetch;
      // More than every slot at once: each must give up rather than wait forever.
      const results = await Promise.allSettled(
        [1, 2, 3, 4].map(() =>
          runOnDemand(() => generateContent({ contents: "hi" })),
        ),
      );
      assert.deepEqual(
        results.map((r) => r.status),
        ["rejected", "rejected", "rejected", "rejected"],
      );
      globalThis.fetch = (async () => answer()) as typeof fetch;
      assert.equal(
        (await runOnDemand(() => generateContent({ contents: "hi" }))).text,
        "[]",
      );
    } finally {
      delete process.env.GEMINI_REQUEST_TIMEOUT_MS;
    }
  });

  it("retries a 503 and returns the answer", async () => {
    const statuses: number[] = [];
    globalThis.fetch = (async () => {
      const res =
        statuses.length === 0
          ? new Response("overloaded", {
              status: 503,
              headers: { "retry-after": "0" },
            })
          : answer();
      statuses.push(res.status);
      return res;
    }) as typeof fetch;
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    assert.deepEqual(statuses, [503, 200]);
  });

  it("retries a per-minute 429", async () => {
    const statuses: number[] = [];
    globalThis.fetch = (async () => {
      const res =
        statuses.length === 0
          ? tooMany("GenerateRequestsPerMinutePerProjectPerModel-FreeTier")
          : answer();
      statuses.push(res.status);
      return res;
    }) as typeof fetch;
    await generateContent({ contents: "hi" });
    assert.deepEqual(statuses, [429, 200]);
  });

  it("doesn't retry other errors", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({ error: { code: 400, message: "bad" } }),
        {
          status: 400,
          headers: { "content-type": "application/json" },
        },
      );
    }) as typeof fetch;
    await assert.rejects(generateContent({ contents: "hi" }));
    assert.equal(calls, 1);
  });
});

describe("background generation budget", () => {
  it("stops background generation at its daily budget but still generates on demand", async () => {
    process.env.GEMINI_GENERATE_BACKGROUND_REQUESTS_PER_DAY = "3";
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return answer();
    }) as typeof fetch;
    try {
      // Earlier tests used some of the budget already, so the fourth request is past it either way.
      const results = await Promise.allSettled(
        [1, 2, 3, 4].map(() => generateContent({ contents: "hi" })),
      );
      const last = results.at(-1)!;
      assert.ok(
        last.status === "rejected" &&
          last.reason instanceof GeminiDailyQuotaError,
      );
      assert.ok(calls <= 3);
      assert.ok(generationPausedUntil()! > Date.now());
      assert.equal(await runOnDemand(async () => generationPausedUntil()), null);
      const before = calls;
      assert.equal(
        (await runOnDemand(() => generateContent({ contents: "hi" }))).text,
        "[]",
      );
      assert.equal(calls, before + 1);
    } finally {
      delete process.env.GEMINI_GENERATE_BACKGROUND_REQUESTS_PER_DAY;
    }
  });
});

// Runs last: the client remembers a used-up quota for the rest of the day.
describe("daily quota", () => {
  it("stops generation for the day after a daily 429, without retrying", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return calls === 1
        ? tooMany("GenerateRequestsPerDayPerProjectPerModel-FreeTier")
        : answer();
    }) as typeof fetch;
    await assert.rejects(
      generateContent({ contents: "hi" }),
      (err) =>
        err instanceof GeminiDailyQuotaError && err.work === "generation",
    );
    await assert.rejects(
      generateContent({ contents: "again" }),
      GeminiDailyQuotaError,
    );
    assert.equal(calls, 1);
    assert.ok(generationPausedUntil()! > Date.now());
    assert.ok((await runOnDemand(async () => generationPausedUntil()))! > Date.now());
  });
});
