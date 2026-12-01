import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasRoom, isDailyQuota, nextQuotaReset, retryAfterMs, retryDelayMs, usableLimit } from "./shared.js";

// A 429 body naming the quota that was hit, as Gemini sends it.
const quotaBody = (quotaId: string) => JSON.stringify({ error: { code: 429, details: [{ violations: [{ quotaId }] }] } });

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

describe("per-minute pacing", () => {
  it("keeps a share of each limit for requests a user is waiting on", () => {
    assert.equal(usableLimit(15, true), 15);
    assert.equal(usableLimit(15, false), 12);
    assert.equal(usableLimit(100, false), 80);
    assert.equal(usableLimit(1, false), 1);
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
