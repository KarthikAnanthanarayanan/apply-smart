import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkBackgroundBudget,
  dailyLimitResetsAt,
  nextQuotaReset,
  useUpDailyQuota,
} from "../dailyQuota.js";
import { GeminiDailyQuotaError } from "../errors.js";

describe("nextQuotaReset", () => {
  it("is the next midnight in Pacific time", () => {
    // 03:42 PST is 11:42 UTC; the next midnight PST is 08:00 UTC the day after.
    assert.equal(
      new Date(
        nextQuotaReset(Date.parse("2026-11-30T11:42:05.250Z")),
      ).toISOString(),
      "2026-12-01T08:00:00.000Z",
    );
    // 23:59 PDT is 06:59 UTC; midnight PDT is 07:00 UTC.
    assert.equal(
      new Date(
        nextQuotaReset(Date.parse("2026-07-01T06:59:00Z")),
      ).toISOString(),
      "2026-07-01T07:00:00.000Z",
    );
  });

  it("is still midnight on the days daylight saving starts and ends", () => {
    // Daylight saving ends on 1 November 2026: 00:30 PDT that day; the next midnight is in PST.
    assert.equal(
      new Date(
        nextQuotaReset(Date.parse("2026-11-01T07:30:00Z")),
      ).toISOString(),
      "2026-11-02T08:00:00.000Z",
    );
    // It starts on 8 March 2026: 00:30 PST that day; the next midnight is in PDT.
    assert.equal(
      new Date(
        nextQuotaReset(Date.parse("2026-03-08T08:30:00Z")),
      ).toISOString(),
      "2026-03-09T07:00:00.000Z",
    );
  });
});

describe("dailyLimitResetsAt", () => {
  it("is null until background work has used its budget, then the reset, for background work only", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.equal(dailyLimitResetsAt("generation", 2), null);
      checkBackgroundBudget("generation", 1, 2);
      assert.equal(dailyLimitResetsAt("generation", 2), null);
      checkBackgroundBudget("generation", 1, 2);
      assert.equal(dailyLimitResetsAt("generation", 2), nextQuotaReset(Date.now()));
      assert.throws(() => checkBackgroundBudget("generation", 1, 2), GeminiDailyQuotaError);
      assert.equal(dailyLimitResetsAt("generation", null), null); // on demand isn't held to the budget
      assert.equal(dailyLimitResetsAt("embedding", 2), null); // and embedding has its own
    } finally {
      console.warn = warn;
    }
  });

  it("is the reset for all generation once Google says the daily quota is used up", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      useUpDailyQuota("generation");
    } finally {
      console.warn = warn;
    }
    assert.equal(dailyLimitResetsAt("generation", null), nextQuotaReset(Date.now()));
    assert.equal(dailyLimitResetsAt("generation", 1_000), nextQuotaReset(Date.now()));
  });
});
