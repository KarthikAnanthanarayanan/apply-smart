import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkDailyQuota, useUpDailyQuota } from "../dailyQuota.js";
import { GeminiDailyQuotaError } from "../errors.js";

describe("checkDailyQuota", () => {
  it("lets work go until Google says the daily quota is used up: no budget of our own holds work back", () => {
    assert.doesNotThrow(() => checkDailyQuota("generation"));
  });

  it("refuses all generation until the reset once Google says the daily quota is used up", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      useUpDailyQuota("generation");
    } finally {
      console.warn = warn;
    }
    assert.throws(
      () => checkDailyQuota("generation"),
      (err) => err instanceof GeminiDailyQuotaError && err.resetsAt > Date.now(),
    );
    assert.doesNotThrow(() => checkDailyQuota("embedding")); // embedding has its own
  });
});
