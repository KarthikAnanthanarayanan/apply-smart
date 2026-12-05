import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runOnDemand } from "../gate.js";
import { generateContent, generationPausedUntil } from "../generate.js";
import { GeminiDailyQuotaError, GeminiRefusedError } from "../errors.js";

process.env.GEMINI_API_KEY ||= "test-key";
process.env.GEMINI_MODEL = "primary-model";
process.env.GEMINI_FALLBACK_MODEL = "fallback-model";

const answer = () => Response.json({ candidates: [{ content: { parts: [{ text: "[]" }] } }] });
// A 429 as Gemini sends it, naming the quota that was hit and how long to wait.
const tooMany = (quotaId: string, retryDelay = "0s") =>
  new Response(
    JSON.stringify({
      error: {
        code: 429,
        details: [{ violations: [{ quotaId }] }, { retryDelay }],
      },
    }),
    {
      status: 429,
    },
  );
const PER_MINUTE = "GenerateRequestsPerMinutePerProjectPerModel";
// Answers each request by the model in its URL, recording which model each went to.
const byModel = (answers: Record<string, () => Response>) => {
  const models: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const model = String(input).match(/models\/([^:]+):/)![1]!;
    models.push(model);
    return answers[model]!();
  }) as typeof fetch;
  return models;
};
const quietly = async <T>(run: () => Promise<T>): Promise<T> => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await run();
  } finally {
    console.warn = warn;
  }
};
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("generateContent", () => {
  it("abandons a request Gemini never answers, freeing its slot for the next one", async () => {
    process.env.GEMINI_REQUEST_TIMEOUT_MS = "50";
    try {
      globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
      // More than every slot at once: each must give up rather than wait forever.
      const results = await Promise.allSettled([1, 2, 3, 4].map(() => runOnDemand(() => generateContent({ contents: "hi" }))));
      assert.deepEqual(
        results.map((r) => r.status),
        ["rejected", "rejected", "rejected", "rejected"],
      );
      globalThis.fetch = (async () => answer()) as typeof fetch;
      assert.equal((await runOnDemand(() => generateContent({ contents: "hi" }))).text, "[]");
    } finally {
      delete process.env.GEMINI_REQUEST_TIMEOUT_MS;
    }
  });

  it("retries a 503 on the same model with backoff (an overloaded model isn't failed over) and returns the answer", async () => {
    let overloaded = 0;
    const models = byModel({
      "primary-model": () => (overloaded++ === 0 ? new Response("overloaded", { status: 503, headers: { "retry-after": "0" } }) : answer()),
      "fallback-model": answer,
    });
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    assert.deepEqual(models, ["primary-model", "primary-model"]);
  });

  it("retries a per-minute 429 once on the same model", async () => {
    let refused = 0;
    const models = byModel({ "primary-model": () => (refused++ === 0 ? tooMany(PER_MINUTE) : answer()) });
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    assert.deepEqual(models, ["primary-model", "primary-model"]);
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

describe("failing over on a 429", () => {
  it("asks the fallback model once the quick retry is refused too", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_MINUTE), "fallback-model": answer });
    assert.equal((await quietly(() => generateContent({ contents: "hi" }))).text, "[]");
    assert.deepEqual(models, ["primary-model", "primary-model", "fallback-model"]);
  });

  it("goes to the fallback model at once when Gemini asks for a long wait, instead of waiting", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_MINUTE, "40s"), "fallback-model": answer });
    const started = Date.now();
    await quietly(() => generateContent({ contents: "hi" }));
    assert.deepEqual(models, ["primary-model", "fallback-model"]);
    assert.ok(Date.now() - started < 1_000);
  });

  it("fails with GeminiRefusedError when the fallback refuses too", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_MINUTE), "fallback-model": () => tooMany(PER_MINUTE) });
    await assert.rejects(
      quietly(() => generateContent({ contents: "hi" })),
      (err) => err instanceof GeminiRefusedError && err.models.join() === "primary-model,fallback-model",
    );
    assert.deepEqual(models, ["primary-model", "primary-model", "fallback-model", "fallback-model"]);
  });

  it("has no fallback when GEMINI_FALLBACK_MODEL is none", async () => {
    process.env.GEMINI_FALLBACK_MODEL = "none";
    try {
      const models = byModel({ "primary-model": () => tooMany(PER_MINUTE) });
      await assert.rejects(generateContent({ contents: "hi" }), GeminiRefusedError);
      assert.deepEqual(models, ["primary-model", "primary-model"]);
    } finally {
      process.env.GEMINI_FALLBACK_MODEL = "fallback-model";
    }
  });
});

describe("background generation", () => {
  it("has no daily budget of its own: background work generates as often as on demand", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return answer();
    }) as typeof fetch;
    await Promise.all(Array.from({ length: 20 }, () => generateContent({ contents: "hi" })));
    assert.equal(calls, 20);
    assert.equal(generationPausedUntil(), null);
  });
});

// Runs last: the client remembers a used-up quota for the rest of the day.
describe("daily quota", () => {
  const PER_DAY = "GenerateRequestsPerDayPerProjectPerModel";

  it("skips a model for the day after its daily 429, without retrying it, and asks the fallback", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_DAY), "fallback-model": answer });
    await quietly(() => generateContent({ contents: "hi" }));
    await quietly(() => generateContent({ contents: "again" }));
    assert.deepEqual(models, ["primary-model", "fallback-model", "fallback-model"]);
    assert.equal(generationPausedUntil(), null);
  });

  it("stops generation for the day once every model's daily quota is used up", async () => {
    const models = byModel({ "primary-model": answer, "fallback-model": () => tooMany(PER_DAY) });
    await assert.rejects(
      quietly(() => generateContent({ contents: "hi" })),
      (err) => err instanceof GeminiDailyQuotaError && err.work === "generation",
    );
    await assert.rejects(
      quietly(() => generateContent({ contents: "again" })),
      GeminiDailyQuotaError,
    );
    assert.deepEqual(models, ["fallback-model"]);
    assert.ok(generationPausedUntil()! > Date.now());
    assert.ok((await runOnDemand(async () => generationPausedUntil()))! > Date.now());
  });
});
