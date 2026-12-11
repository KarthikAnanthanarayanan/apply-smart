import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { isFirstPage, listFeed } from "../listFeed.js";

const { DATABASE_URL } = process.env;

describe("listFeed", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const word = `feedtest${run}`; // in every test job's title, so ?q= finds only them
  const ids: string[] = [];

  before(async () => {
    await client.connect();
    const { rows: companies } = await client.query<{ id: string }>(
      `insert into companies (name, job_board, company_board_id, logo_path)
       values ($1, 'greenhouse', $2, 'c1.abc123.webp'), ($1, 'prosple', $3, null) returning id`,
      [`Acme ${run}`, `test-feed-greenhouse-${run}`, `test-feed-prosple-${run}`],
    );
    const [acme, prosple] = companies.map((company) => company.id);
    // Newest first: 1 and 2 by posting date, then 3 and 4, which have none, by when they were updated.
    for (const [n, companyId, city, state, morePlaces, workMode, type, postedAt, pay] of [
      [1, acme, " Sydney ", "New South Wales", 2, null, "internship", "2020-11-21", { min: 78_000, max: 85_000, unit: "year" }],
      [2, prosple, null, null, 0, "remote", null, "2020-11-20", null],
      [3, acme, null, null, 0, null, null, null, null],
      [4, acme, null, null, 0, null, null, null, null],
    ] as const) {
      const { rows } = await client.query<{ id: string }>(
        `insert into jobs (company_id, company_name, board_job_id, duplicate_key, title, city, state, more_places, apply_url, raw_data,
                           last_updated, work_mode, employment_type, posted_at)
         values ($1, 'Acme', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
        [
          companyId,
          String(n),
          `${word}-${n}`,
          `${word} Job ${n}`,
          city,
          state,
          morePlaces,
          `https://example.com/${n}`,
          { facts: pay ? { pay } : {} },
          `2020-12-0${5 - n}T01:02:03.123456Z`,
          workMode,
          type,
          postedAt,
        ],
      );
      ids.push(rows[0]!.id);
    }
  });

  after(async () => {
    await client.query("delete from companies where company_board_id like $1", [`test-feed-%-${run}`]);
    await client.end();
  });

  it("returns a page of jobs with where each is shown, its pay and logo, the total, and a cursor when more follow", async () => {
    const page = await listFeed({ q: [word], limit: ["2"] });
    assert.ok(page.ok);
    assert.equal(page.total, 4);
    const { logoUrl, isFresh: _, ...first } = page.jobs[0]!;
    assert.match(logoUrl!, /^https?:\/\/.+\/storage\/v1\/object\/public\/logos\/c1\.abc123\.webp$/);
    assert.deepEqual(first, {
      jobId: ids[0],
      title: `${word} Job 1`,
      company: "Acme",
      city: "Sydney",
      state: "New South Wales",
      location: "Sydney NSW +2",
      pay: "$78k–$85k",
      applyUrl: "https://example.com/1",
      workMode: null,
      employmentType: "internship",
      postedAt: "2020-11-21T00:00:00+00:00",
      listing: false,
    });
    const second = page.jobs[1]!;
    assert.deepEqual([second.location, second.pay, second.logoUrl, second.listing], ["Remote (Australia)", null, null, true]);
    assert.deepEqual(JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString())[2], ids[1]);

    // On from a job without a posting date, to the last page, which gives no cursor.
    const third = await listFeed({ q: [word], limit: ["1"], cursor: [page.nextCursor!] });
    assert.ok(third.ok);
    assert.deepEqual(
      third.jobs.map((job) => job.jobId),
      [ids[2]],
    );
    const last = await listFeed({ q: [word], limit: ["2"], cursor: [third.nextCursor!] });
    assert.ok(last.ok);
    assert.deepEqual(
      last.jobs.map((job) => job.jobId),
      [ids[3]],
    );
    assert.equal(last.nextCursor, null);
  });

  it("lists a user's More roles without counting them", async () => {
    const page = await listFeed({ q: [word] }, randomUUID());
    assert.ok(page.ok);
    assert.equal(page.jobs.length, 4);
    assert.equal(page.total, null);
  });

  for (const [query, reason] of [
    [{ limit: ["101"] }, /at most 100/],
    [{ limit: ["two"] }, /must be a number/],
    [{ cursor: ["nope"] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify([1, "yesterday", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify(["2026-12-01T01:02:03Z", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify([0, "2026-12-01T01:02:03Z", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [{ q: ["x".repeat(301)] }, /at most 300/],
  ] as [Record<string, string[]>, RegExp][]) {
    it(`refuses ${JSON.stringify(query)}`, async () => {
      const page = await listFeed(query);
      assert.ok(!page.ok);
      assert.match(page.reason, reason);
    });
  }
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
});
