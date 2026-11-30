import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getJsonRetrying, isTransientFailure, retryWaitMs } from "../http.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("retryWaitMs", () => {
  it("backs off 2s, 4s, 8s, waiting longer when the board asks, up to a minute", () => {
    assert.equal(retryWaitMs(0, null), 2_000);
    assert.equal(retryWaitMs(2, null), 8_000);
    assert.equal(retryWaitMs(0, 30_000), 30_000);
    assert.equal(retryWaitMs(0, 3_600_000), 60_000);
  });
});

describe("getJsonRetrying", () => {
  it("reads Retry-After from a 429 and retries", { timeout: 10_000 }, async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return calls === 1
        ? new Response("slow down", { status: 429, headers: { "retry-after": "1" } })
        : new Response("{}", { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const started = Date.now();
    const res = await getJsonRetrying("https://board.example/jobs");
    assert.ok(res.ok);
    assert.equal(calls, 2);
    assert.ok(Date.now() - started >= 1_900); // the 2s backoff, which is longer than the 1s asked for
  });
});

describe("getJson", () => {
  it("releases the body of a failed response", async () => {
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => void (cancelled = true) });
    globalThis.fetch = (async () => new Response(body, { status: 500 })) as typeof fetch;
    const { getJson } = await import("../http.js");
    const res = await getJson("https://board.example/jobs");
    assert.equal(res.ok, false);
    assert.equal(cancelled, true);
  });
});

describe("getJson timeouts", () => {
  it("says a body that took too long timed out, not that it was invalid JSON", async () => {
    globalThis.fetch = (async () => {
      const body = new ReadableStream({
        pull: (controller) => controller.error(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
      });
      return new Response(body, { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const { getJson } = await import("../http.js");
    const res = await getJson("https://board.example/jobs");
    assert.equal(res.ok, false);
    assert.match((res as { reason: string }).reason, /^timed out after 15s reading the response$/);
  });
});

describe("isTransientFailure", () => {
  it("is true for timeouts, network errors, rate limiting and server errors only", () => {
    assert.equal(isTransientFailure({ reason: "timed out after 15s" }), true);
    assert.equal(isTransientFailure({ reason: "timed out after 15s reading the response" }), true);
    assert.equal(isTransientFailure({ reason: "network error: ECONNRESET" }), true);
    assert.equal(isTransientFailure({ reason: "HTTP 429 Too Many Requests", status: 429 }), true);
    assert.equal(isTransientFailure({ reason: "HTTP 502 Bad Gateway", status: 502 }), true);
    assert.equal(isTransientFailure({ reason: "board not found (404)", status: 404 }), false);
    assert.equal(isTransientFailure({ reason: "HTTP 403 Forbidden", status: 403 }), false);
    assert.equal(isTransientFailure({ reason: "response wasn't JSON" }), false);
    assert.equal(isTransientFailure({ reason: "unexpected response shape: expected jobs" }), false);
  });
});
