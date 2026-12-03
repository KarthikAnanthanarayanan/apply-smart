import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

// Runs list_matches and match_candidates against the database inside a transaction that is rolled back.
describe("matching SQL functions", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const alice = randomUUID();
  const bob = randomUUID();
  const title = `test title ${alice}`;
  const jobs: Record<string, string> = {};
  let company: string;

  before(async () => {
    await client.connect();
    await client.query("begin");
    for (const id of [alice, bob]) {
      await client.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.test`]);
      await client.query("insert into profiles (id) values ($1)", [id]);
    }
    company = (
      await client.query("insert into companies (name, job_board, company_board_id) values ('Acme', 'lever', $1) returning id", [
        `test-${alice}`,
      ])
    ).rows[0].id;
    for (const [key, state, workMode] of [
      ["inState", "Victoria", null],
      ["remote", null, "remote"],
      ["unknown", null, null],
      ["elsewhere", "Queensland", null],
    ] as const) {
      const id = randomUUID();
      jobs[key] = id;
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, duplicate_key, title, state, work_mode, raw_data)
         values ($1::uuid, $2, 'Acme', $1::text, $1::text, $5, $3, $4, '{}')`,
        [id, company, state, workMode, title],
      );
    }
    // Alice: three matches, two with the same score; Bob: one.
    await client.query(
      `insert into job_matches (user_id, job_id, match_score, scored_at) values
       ($1, $2, 90, '2026-11-01'), ($1, $3, 70, '2026-11-02'), ($1, $4, 70, '2026-11-03'), ($5, $6, 99, '2026-11-01')`,
      [alice, jobs.inState, jobs.remote, jobs.unknown, bob, jobs.elsewhere],
    );
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  const list = async (userId: string, limit: number, after: [number, string, string] | null = null) =>
    (
      await client.query<{ job_id: string; match_score: number; scored_at: Date }>(
        "select * from list_matches($1, $2, p_after_score => $3, p_after_scored_at => $4, p_after_job_id => $5)",
        [userId, limit, after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null],
      )
    ).rows;

  it("lists only the user's matches, best score first, then newest", async () => {
    assert.deepEqual(
      (await list(alice, 10)).map((r) => r.job_id),
      [jobs.inState, jobs.unknown, jobs.remote],
    );
    assert.deepEqual(
      (await list(bob, 10)).map((r) => r.job_id),
      [jobs.elsewhere],
    );
  });

  it("pages from a row without repeating or skipping one, through tied scores", async () => {
    const [first] = await list(alice, 1);
    const [second] = await list(alice, 1, [first!.match_score, first!.scored_at.toISOString(), first!.job_id]);
    const [third] = await list(alice, 1, [second!.match_score, second!.scored_at.toISOString(), second!.job_id]);
    assert.deepEqual(
      [first, second, third].map((r) => r!.job_id),
      [jobs.inState, jobs.unknown, jobs.remote],
    );
    assert.deepEqual(await list(alice, 1, [third!.match_score, third!.scored_at.toISOString(), third!.job_id]), []);
  });

  it("splits matches into open and applied views, keeps applied ones out of the open view, and pages applied by date", async () => {
    await client.query("savepoint views");
    try {
      await client.query("update job_matches set applied_at = $3 where user_id = $1 and job_id = $2", [alice, jobs.inState, "2026-12-01"]);
      await client.query("update job_matches set applied_at = $3 where user_id = $1 and job_id = $2", [alice, jobs.remote, "2026-12-02"]);
      const view = async (name: string, limit = 10, after: [string, string] | null = null) =>
        (
          await client.query<{ job_id: string; applied_at: Date | null }>(
            "select job_id, applied_at from list_matches($1, $2, $3, p_after_applied_at => $4, p_after_job_id => $5)",
            [alice, limit, name, after?.[0] ?? null, after?.[1] ?? null],
          )
        ).rows;
      assert.deepEqual(
        (await view("open")).map((r) => r.job_id),
        [jobs.unknown],
      );
      assert.deepEqual(
        (await view("applied")).map((r) => r.job_id),
        [jobs.remote, jobs.inState],
      );
      const [first] = await view("applied", 1);
      assert.deepEqual(
        (await view("applied", 10, [first!.applied_at!.toISOString(), first!.job_id])).map((r) => r.job_id),
        [jobs.inState],
      );
      assert.deepEqual(await view("anything else"), []);
    } finally {
      await client.query("rollback to savepoint views");
    }
  });

  it("lists every graded match not applied to in Yours, whatever its score, and counts the feed's other jobs as More roles", async () => {
    await client.query("savepoint bands");
    try {
      await client.query("update job_matches set match_score = 12 where user_id = $1 and job_id = $2", [alice, jobs.unknown]);
      await client.query("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [alice, jobs.remote]);
      const view = async (name: string) =>
        (await client.query<{ job_id: string }>("select job_id from list_matches($1, 10, $2)", [alice, name])).rows.map((r) => r.job_id);
      assert.deepEqual(await view("yours"), [jobs.inState, jobs.unknown]);
      assert.deepEqual(await view("more"), []);
      assert.deepEqual(await view("applied"), [jobs.remote]);
      const others = (
        await client.query<{ n: number }>(
          `select count(*)::int as n from jobs j join companies c on c.id = j.company_id
           where not c.intermediary and j.id not in (select job_id from job_matches where user_id = $1)`,
          [alice],
        )
      ).rows[0]!.n;
      const { rows } = await client.query("select yours::int, more::int, applied::int from match_view_counts($1)", [alice]);
      assert.deepEqual(rows, [{ yours: 2, more: others, applied: 1 }]);
    } finally {
      await client.query("rollback to savepoint bands");
    }
  });

  it("leaves a user's graded jobs, applied ones included, out of the feed for their More roles", async () => {
    const feed = async (exclude: string | null) =>
      (
        await client.query<{ job_id: string }>("select job_id from feed_jobs(100000, p_words => $1, p_exclude_user => $2)", [
          [`%${title}%`],
          exclude,
        ])
      ).rows
        .map((r) => r.job_id)
        .sort();
    const all = Object.values(jobs).sort();
    assert.deepEqual(await feed(null), all);
    assert.deepEqual(await feed(alice), [jobs.elsewhere]);
    assert.deepEqual(
      await feed(bob),
      all.filter((id) => id !== jobs.elsewhere),
    );
  });

  it("marks the 20 open jobs posted most recently fresh, across every job rather than per page or per user", async () => {
    await client.query("savepoint fresh");
    try {
      // Posted after every real job, so these are the freshest in the database.
      const posted: string[] = [];
      for (let i = 0; i < 21; i++) {
        const { rows } = await client.query(
          `insert into jobs (company_id, company_name, board_job_id, duplicate_key, title, raw_data, posted_at)
           values ($1, 'Acme', $2, $2, $3, '{}', now() + interval '1 day' - $4 * interval '1 minute') returning id`,
          [company, randomUUID(), `fresh job ${i} ${alice}`, i],
        );
        posted.push(rows[0].id);
      }
      await client.query("update jobs set posted_at = now() - interval '1 year' where id = $1", [jobs.inState]);
      const fresh = (await client.query<{ id: string }>("select fresh_job_ids() as id")).rows.map((r) => r.id);
      assert.deepEqual(fresh, posted.slice(0, 20));

      // The feed's first page and a later one agree, and job 21 isn't fresh even on a page of its own.
      const feed = async (limit: number, after: [Date | null, Date, string] | null = null) =>
        (
          await client.query<{ job_id: string; is_fresh: boolean; posted_at: Date | null; last_updated: Date }>(
            "select job_id, is_fresh, posted_at, last_updated from feed_jobs($1, $2, $3, $4)",
            [limit, after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null],
          )
        ).rows;
      const first = await feed(20);
      assert.deepEqual(
        first.map((r) => [r.job_id, r.is_fresh]),
        posted.slice(0, 20).map((id) => [id, true]),
      );
      const last = first.at(-1)!;
      const [next] = await feed(1, [last.posted_at, last.last_updated, last.job_id]);
      assert.deepEqual([next!.job_id, next!.is_fresh], [posted[20], false]);

      // A match says the same of its job.
      await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 75), ($1, $3, 74)", [
        alice,
        posted[0],
        posted[20],
      ]);
      const { rows } = await client.query<{ job_id: string; is_fresh: boolean }>(
        "select job_id, is_fresh from list_matches($1, 10, 'yours')",
        [alice],
      );
      assert.deepEqual(
        rows.filter((r) => r.job_id === posted[0] || r.job_id === posted[20]).map((r) => [r.job_id, r.is_fresh]),
        [
          [posted[0], true],
          [posted[20], false],
        ],
      );
    } finally {
      await client.query("rollback to savepoint fresh");
    }
  });

  it("lists every scored match, a score of 0 included", async () => {
    await client.query("savepoint zero");
    try {
      await client.query("update job_matches set match_score = 0 where user_id = $1 and job_id = $2", [alice, jobs.unknown]);
      const all = await list(alice, 10);
      assert.equal(all.length, 3);
      assert.equal(all.at(-1)!.job_id, jobs.unknown);
    } finally {
      await client.query("rollback to savepoint zero");
    }
  });

  const addJob = (jobTitle: string) =>
    client.query(
      `insert into jobs (company_id, company_name, board_job_id, duplicate_key, title, raw_data)
       values ($1, 'Acme', $2, $2, $3, '{}')`,
      [company, randomUUID(), jobTitle],
    );

  it("lists matches scored with other details as stale, best previous score first, leaving applied ones out", async () => {
    await client.query("savepoint stale");
    try {
      const stale = async () =>
        (await client.query<{ id: string; previous_score: number }>("select id, previous_score from stale_matches($1, 10)", [alice])).rows;
      assert.deepEqual(await stale(), [], "matches and profiles from before hashes count as current");

      await client.query("update profiles set profile_hash = 'after' where id = $1", [alice]);
      await client.query("update job_matches set profile_hash = 'after' where user_id = $1 and job_id = $2", [alice, jobs.unknown]);
      await client.query("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [alice, jobs.remote]);
      assert.deepEqual(
        (await stale()).map((r) => [r.id, r.previous_score]),
        [[jobs.inState, 90]],
      );

      // Re-scoring in place keeps applied_at and takes the row off the stale list.
      await client.query(
        `insert into job_matches (user_id, job_id, match_score, profile_hash) values ($1, $2, 64, 'after')
         on conflict (user_id, job_id) do update set match_score = excluded.match_score, profile_hash = excluded.profile_hash`,
        [alice, jobs.inState],
      );
      assert.deepEqual(await stale(), []);
      const { rows } = await client.query("select applied_at is not null as applied from job_matches where user_id = $1 and job_id = $2", [
        alice,
        jobs.remote,
      ]);
      assert.deepEqual(rows, [{ applied: true }]);
    } finally {
      await client.query("rollback to savepoint stale");
    }
  });

  it("counts at most 3 re-scoring runs a user a day", async () => {
    await client.query("savepoint rescores");
    try {
      const claim = async (day: string) =>
        (await client.query<{ ok: boolean }>("select claim_rescore_run($1, $2, 3) as ok", [alice, day])).rows[0]!.ok;
      assert.deepEqual(
        [await claim("2026-12-03"), await claim("2026-12-03"), await claim("2026-12-03"), await claim("2026-12-03")],
        [true, true, true, false],
      );
      assert.equal(await claim("2026-12-04"), true);
      assert.equal((await client.query<{ ok: boolean }>("select claim_rescore_run($1, '2026-12-04', 3) as ok", [bob])).rows[0]!.ok, true);
    } finally {
      await client.query("rollback to savepoint rescores");
    }
  });
});
