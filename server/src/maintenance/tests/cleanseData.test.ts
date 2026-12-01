import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expiryCutoff } from "../cleanseData.js";
import { filterJobs } from "../../jobs/ingest/ingestJobs.js";

const DAY = 24 * 60 * 60 * 1000;

describe("expiryCutoff", () => {
  it("doesn't delete a job ingested at the age limit when cleansing runs later that night", () => {
    const ingestedAt = Date.parse("2026-11-30T15:00:00Z");
    const postedAt = new Date(ingestedAt - 20 * DAY).toISOString(); // "Posted 20 Days Ago"
    const kept = filterJobs("company", [
      { boardJobId: "1", title: "Nurse", city: null, state: null, country: "Australia", remote: false, applyUrl: null, raw: {}, updatedAt: postedAt },
    ], ingestedAt);
    assert.equal(kept.length, 1);
    const cleansedAt = ingestedAt + 60 * 60 * 1000;
    assert.ok(postedAt >= expiryCutoff(cleansedAt));
  });

  it("doesn't delete a job kept just before midnight when cleansing runs just after", () => {
    const ingestedAt = Date.parse("2026-11-30T23:50:00Z");
    const kept = filterJobs("company", [
      { boardJobId: "1", title: "Nurse", city: null, state: null, country: "Australia", remote: false, applyUrl: null, raw: {}, updatedAt: "2026-11-10T00:00:00.000Z" },
    ], ingestedAt);
    assert.equal(kept.length, 1);
    assert.ok("2026-11-10T00:00:00.000Z" >= expiryCutoff(ingestedAt + 60 * 60 * 1000));
  });

  it("deletes jobs a day past the age limit", () => {
    const now = Date.parse("2026-11-30T15:00:00Z");
    assert.ok(new Date(now - 22 * DAY).toISOString() < expiryCutoff(now));
  });
});
