import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withReadFacts } from "../../jobs/ingest/jobContent.js";
import { signalsUpdate } from "../backfillTitleSignals.js";

describe("signalsUpdate", () => {
  it("gives a job saved before title signals what ingest now stores, from its title and stored facts", () => {
    const update = signalsUpdate({
      title: "Senior Registered Nurses",
      raw_data: { facts: { seniority: "senior", credentials: ["ahpra"] } },
    });
    assert.deepEqual(update, {
      title_words: ["registered", "nurse"],
      title_field: "health",
      summary: "Role: registered nurses. Field: health. Level: senior. Must-haves: AHPRA registration.",
    });
  });

  it("leaves a job that already has them as ingest saves them", () => {
    const raw = withReadFacts("Senior Registered Nurses", { descriptionPlain: "Care for patients on the ward." });
    assert.equal(signalsUpdate({ title: "Senior Registered Nurses", raw_data: raw }), null);
  });

  it("reads facts that can't be read as none, and skips a job with no board data", () => {
    const update = signalsUpdate({ title: "Chef", raw_data: { facts: "unreadable" } });
    assert.equal(update?.summary, "Role: chef. Field: hospitality. Level: any. Must-haves: none.");
    assert.equal(signalsUpdate({ title: "Chef", raw_data: null }), null);
  });
});
