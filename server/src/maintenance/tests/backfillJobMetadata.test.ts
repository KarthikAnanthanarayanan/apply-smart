import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countsTable, planUpdate, type StoredJob } from "../backfillJobMetadata.js";

const NOW = Date.parse("2026-12-03T00:00:00Z");

function stored(overrides: Partial<StoredJob> = {}): StoredJob {
  return {
    id: "1",
    job_board: "ashby",
    title: "Support Engineer",
    raw_data: { workplaceType: "Hybrid", employmentType: "FullTime", publishedAt: "2026-11-27T03:24:50.929Z" },
    last_updated: "2026-11-27T03:24:50.929Z",
    work_mode: null,
    employment_type: null,
    posted_at: null,
    ...overrides,
  };
}

describe("planUpdate", () => {
  it("fills empty values from raw_data", () => {
    assert.deepEqual(planUpdate(stored(), NOW), {
      values: { work_mode: "hybrid", employment_type: "full_time", posted_at: "2026-11-27T03:24:50.929Z" },
      changed: ["work_mode", "employment_type", "posted_at"],
    });
  });

  it("keeps values already there, so a second run changes nothing", () => {
    const filled = stored({ work_mode: "on_site", employment_type: "full_time", posted_at: "2026-11-27T03:24:50.929Z" });
    assert.deepEqual(planUpdate(filled, NOW), {
      values: { work_mode: "on_site", employment_type: "full_time", posted_at: "2026-11-27T03:24:50.929Z" },
      changed: [],
    });
  });

  it("reads what the ad says when the board's fields aren't kept", () => {
    const kept = stored({ job_board: "workday", raw_data: { description: "<p>This is a permanent full-time position.</p>" } });
    assert.equal(planUpdate(kept, NOW).values.employment_type, "full_time");
  });
});

describe("countsTable", () => {
  it("prints each board and a total", () => {
    const set = { work_mode: 1, employment_type: 2, posted_at: 3 };
    const empty = { work_mode: 4, employment_type: 3, posted_at: 2 };
    const table = countsTable(new Map([["ashby", { scanned: 5, set, empty }]]));
    assert.match(table, /\| ashby \|\s+5 \|\s+1 \|\s+4 \|\s+2 \|\s+3 \|\s+3 \|\s+2 \|/);
    assert.match(table, /\| total \|\s+5 \|/);
  });
});
