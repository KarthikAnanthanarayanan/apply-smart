import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { FeedRow, JobFilterArgs } from "../../../../../database/queries/feed.js";
import { cachedFirstPage, clearFeedCounts, isFirstPage, listFeed, type FeedDeps, type FeedPage } from "../listFeed.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number): FeedRow => ({
  job_id: ID(n),
  title: `Job ${n}`,
  company: "Acme",
  city: n === 1 ? " Sydney " : null,
  state: n === 1 ? "New South Wales" : null,
  more_places: n === 1 ? 2 : 0,
  apply_url: `https://example.com/${n}`,
  last_updated: `2026-12-0${n}T01:02:03.123456+00:00`,
  work_mode: n === 2 ? "remote" : null,
  employment_type: n === 1 ? "internship" : null,
  posted_at: n === 3 ? null : `2026-11-2${n}T00:00:00+00:00`,
  is_fresh: n === 1,
  pay: n === 1 ? { min: 78_000, max: 85_000, unit: "year" } : null,
  logo: n === 1 ? "c1.abc123.webp" : null,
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
    listed: async () => new Set(),
    now: () => 0,
    ...overrides,
  };
  return { d, loads, counts: () => counts };
}

describe("listFeed", () => {
  beforeEach(() => clearFeedCounts());

  it("returns a page of jobs with where each is shown, its pay and logo, the total, and a cursor when more follow", async () => {
    const { d, loads } = deps([row(1), row(2), row(3)]);
    const page = await listFeed({ limit: ["2"] }, d);
    assert.ok(page.ok);
    assert.equal(page.total, 42);
    const { logoUrl, ...first } = page.jobs[0]!;
    assert.match(logoUrl!, /^https?:\/\/.+\/storage\/v1\/object\/public\/logos\/c1\.abc123\.webp$/);
    assert.deepEqual(first, {
      jobId: ID(1),
      title: "Job 1",
      company: "Acme",
      city: "Sydney",
      state: "New South Wales",
      location: "Sydney NSW +2",
      pay: "$78k–$85k",
      applyUrl: "https://example.com/1",
      workMode: null,
      employmentType: "internship",
      postedAt: "2026-11-21T00:00:00+00:00",
      isFresh: true,
      listing: false,
    });
    assert.equal(page.jobs[1]!.location, "Remote (Australia)");
    assert.equal(page.jobs[1]!.pay, null);
    assert.equal(page.jobs[1]!.logoUrl, null);
    assert.equal(loads[0]![1], 3);
    const next = JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString());
    assert.deepEqual(next, ["2026-11-22T00:00:00+00:00", "2026-12-02T01:02:03.123456+00:00", ID(2)]);

    const second = await listFeed({ limit: ["2"], cursor: [page.nextCursor!] }, d);
    assert.ok(second.ok);
    assert.deepEqual(loads[1]![2], next);
  });

  it("pages on from a job without a posting date", async () => {
    const { d, loads } = deps([row(3), row(4)]);
    const page = await listFeed({ limit: ["1"] }, d);
    assert.ok(page.ok);
    const next = JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString());
    assert.deepEqual(next, [null, "2026-12-03T01:02:03.123456+00:00", ID(3)]);
    await listFeed({ limit: ["1"], cursor: [page.nextCursor!] }, d);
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
    await listFeed({ q: ["nurse"] }, d);
    await listFeed({ q: ["nurse"], limit: ["5"] }, d);
    await listFeed({ q: ["welder"] }, d);
    assert.equal(counts(), 2);
    now = 10 * 60_000 + 1;
    await listFeed({ q: ["nurse"] }, d);
    assert.equal(counts(), 3);
  });

  for (const [query, reason] of [
    [{ limit: ["101"] }, /at most 100/],
    [{ limit: ["two"] }, /must be a number/],
    [{ cursor: ["nope"] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify([1, "yesterday", ID(1)])).toString("base64url")] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify(["2026-12-01T01:02:03Z", ID(1)])).toString("base64url")] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify([0, "2026-12-01T01:02:03Z", ID(1)])).toString("base64url")] }, /cursor isn't valid/],
    [{ q: ["x".repeat(301)] }, /at most 300/],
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

describe("listFeed's listing flag", () => {
  it("marks the jobs whose Apply link opens a listing, not the employer's page", async () => {
    const { d } = deps([row(1), row(2)], { listed: async (ids) => new Set(ids.filter((id) => id === ID(2))) });
    const page = await listFeed({}, d);
    assert.ok(page.ok);
    assert.deepEqual(
      page.jobs.map((job) => job.listing),
      [false, true],
    );
  });
});

describe("listFeed for a user's More roles", () => {
  it("leaves out the user's graded jobs and doesn't count", async () => {
    const loads: unknown[] = [];
    let counted = false;
    const page = await listFeed(
      { limit: ["5"] },
      {
        load: async (_filters, _limit, _after, excludeUser) => {
          loads.push(excludeUser);
          return [];
        },
        count: async () => {
          counted = true;
          return 0;
        },
        listed: async () => new Set(),
        now: () => 0,
      },
      "user-1",
    );
    assert.deepEqual(loads, ["user-1"]);
    assert.equal(counted, false);
    assert.deepEqual(page, { ok: true, jobs: [], nextCursor: null, total: null });
  });
});

describe("the feed's first page", () => {
  it("is a request with no keywords, no cursor and the default limit", () => {
    assert.equal(isFirstPage({}), true);
    assert.equal(isFirstPage({ limit: ["30"], q: ["  "] }), true);
    assert.equal(isFirstPage({ q: ["nurse"] }), false);
    assert.equal(isFirstPage({ cursor: ["abc"] }), false);
    assert.equal(isFirstPage({ limit: ["5"] }), false);
    assert.equal(isFirstPage({ sort: ["old"] }), false);
  });

  const page = (total: number): FeedPage => ({ ok: true, jobs: [], nextCursor: null, total });

  it("is built once, then rebuilt in the background once it's a minute old", async () => {
    let clock = 0;
    let builds = 0;
    const first = cachedFirstPage(async () => page(++builds), { ttlMs: 60_000, now: () => clock });
    assert.deepEqual(await first(), page(1));
    clock = 59_000;
    assert.deepEqual(await first(), page(1));
    assert.equal(builds, 1);

    clock = 61_000;
    assert.deepEqual(await first(), page(1), "the old page while the new one builds");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(await first(), page(2));
    assert.equal(builds, 2);
  });

  it("isn't kept when its build fails, and keeps the old page when a rebuild fails", async () => {
    let clock = 0;
    let fail = true;
    let builds = 0;
    const first = cachedFirstPage(
      async () => {
        builds++;
        if (fail) throw new Error("database down");
        return page(builds);
      },
      { ttlMs: 1000, now: () => clock },
    );
    await assert.rejects(first(), /database down/);
    fail = false;
    assert.deepEqual(await first(), page(2));

    fail = true;
    clock = 5000;
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.deepEqual(await first(), page(2));
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(await first(), page(2));
    } finally {
      console.warn = warn;
    }
  });

  it("isn't kept when the database answers with a reason", async () => {
    let builds = 0;
    const first = cachedFirstPage(async () => (++builds === 1 ? { ok: false, reason: "no" } : page(builds)));
    await assert.rejects(first(), /no/);
    assert.deepEqual(await first(), page(2));
  });
});
