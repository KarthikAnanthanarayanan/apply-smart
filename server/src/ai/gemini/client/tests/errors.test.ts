import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isDailyQuota } from "../errors.js";

// A 429 body naming the quota that was hit, as Gemini sends it.
const quotaBody = (quotaId: string) =>
  JSON.stringify({
    error: { code: 429, details: [{ violations: [{ quotaId }] }] },
  });

describe("isDailyQuota", () => {
  it("tells a daily quota from a per-minute one by its quotaId", () => {
    assert.equal(
      isDailyQuota(
        quotaBody("GenerateRequestsPerDayPerProjectPerModel-FreeTier"),
      ),
      true,
    );
    assert.equal(
      isDailyQuota(
        quotaBody(
          "EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier",
        ),
      ),
      true,
    );
    assert.equal(
      isDailyQuota(
        quotaBody("GenerateRequestsPerMinutePerProjectPerModel-FreeTier"),
      ),
      false,
    );
  });

  it("ignores PerDay anywhere but a quotaId", () => {
    assert.equal(
      isDailyQuota(JSON.stringify({ error: { message: "PerDay" } })),
      false,
    );
    assert.equal(isDailyQuota("PerDay, not JSON"), false);
  });
});
