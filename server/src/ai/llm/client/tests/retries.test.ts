import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { retryAfterMs, retryDelayMs } from "../retries.js";

describe("retryAfterMs", () => {
  it("reads Gemini's retryDelay in the error body", () => {
    const body = JSON.stringify({
      error: { code: 429, details: [{ retryDelay: "23s" }] },
    });
    assert.equal(retryAfterMs(body), 23_000);
    assert.equal(retryAfterMs("{}"), null);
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
