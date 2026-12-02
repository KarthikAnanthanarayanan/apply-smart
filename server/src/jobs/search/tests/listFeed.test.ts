import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { FeedRow, JobFilterArgs } from "../../../../../database/queries/feed.js";
import { clearFeedCounts, listFeed, type FeedDeps } from "../listFeed.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number): FeedRow => ({
  job_id: ID(n),
  title: `Job ${n}`,
  company: "Acme",
  city: n === 1 ? " Sydney " : null,
  state: n === 1 ? "New South Wales" : null,
  remote: n === 2,
  apply_url: `https://example.com/${n}`,
  last_updated: `2026-12-0${n}T01:02:03.123456+00:00`,
});

function deps(rows: FeedRow[], overrides: Partial<FeedDeps> = {}) {
  const loads: [JobFilterArgs, number, unknown][] = [];
  let counts = 0;
  const d: FeedDeps = {
    load: async (filters, limit, after) => {
      loads.push([filters, limit, after]);
      return rows.slice(0, limit);
    },
    count: async () => (counts++, 42),
    now: () => 0,
    ...overrides,
  };
  return { d, loads, counts: () => counts };
}

describe("listFeed", () => {
  beforeEach(() => clearFeedCounts());

  it("returns a page of jobs with where each is shown, the total, and a cursor when more follow", async () => {
    const { d, loads } = deps([row(1), row(2), row(3)]);
    const page = await listFeed({ limit: ["2"] }, d);
    assert.ok(page.ok);
    assert.equal(page.total, 42);
    assert.deepEqual(page.jobs[0], {
      jobId: ID(1),
      title: "Job 1",
      company: "Acme",
      city: "Sydney",
      state: "New South Wales",
      remote: false,
      location: "Sydney, New South Wales",
      applyUrl: "https://example.com/1",
      lastUpdated: "2026-12-01T01:02:03.123456+00:00",
    });
    assert.equal(page.jobs[1]!.location, "Remote");
    assert.equal(loads[0]![1], 3);
    const next = JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString());
    assert.deepEqual(next, ["2026-12-02T01:02:03.123456+00:00", ID(2)]);

    const second = await listFeed({ limit: ["2"], cursor: [page.nextCursor!] }, d);
    assert.ok(second.ok);
    assert.deepEqual(loads[1]![2], next);
  });

  it("gives no cursor on the last page", async () => {
    const page = await listFeed({}, deps([row(1)]).d);
    assert.ok(page.ok);
    assert.equal(page.nextCursor, null);
  });

  it("counts each set of filters once in ten minutes", async () => {
    let now = 0;
    const { d, counts } = deps([], { now: () => now });
    await listFeed({ remote: ["true"] }, d);
    await listFeed({ remote: ["true"], limit: ["5"] }, d);
    await listFeed({ remote: ["false"] }, d);
    assert.equal(counts(), 2);
    now = 10 * 60_000 + 1;
    await listFeed({ remote: ["true"] }, d);
    assert.equal(counts(), 3);
  });

  for (const [query, reason] of [
    [{ limit: ["51"] }, /at most 50/],
    [{ limit: ["two"] }, /must be a number/],
    [{ cursor: ["nope"] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify(["yesterday", ID(1)])).toString("base64url")] }, /cursor isn't valid/],
    [{ state: ["Ontario"] }, /isn't an Australian state/],
  ] as [Record<string, string[]>, RegExp][]) {
    it(`refuses ${JSON.stringify(query)}`, async () => {
      const { d, loads } = deps([]);
      const page = await listFeed(query, d);
      assert.ok(!page.ok);
      assert.match(page.reason, reason);
      assert.equal(loads.length, 0);
    });
  }
});
