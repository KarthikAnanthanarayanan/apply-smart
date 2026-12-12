import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const alice = randomUUID();
const bob = randomUUID();
const title = `test title ${alice}`;
const jobs: Record<string, string> = {};
let company: string;

const list = async (userId: string, limit: number, after: [number, string] | null = null) =>
  (
    await client.query<{ job_id: string; match_score: number }>(
      "select * from list_matches($1, $2, p_after_score => $3, p_after_job_id => $4)",
      [userId, limit, after?.[0] ?? null, after?.[1] ?? null],
    )
  ).rows;
// Alice's two jobs scoring 70, by job id, highest first.
const tied = () => [jobs.remote!, jobs.unknown!].sort().reverse();

// Alice's matches in a view, applied ones paged by date.
async function appliedView(name: string, limit = 10, after: [string, string] | null = null) {
  return (
    await client.query<{ job_id: string; applied_at: Date | null }>(
      "select job_id, applied_at from list_matches($1, $2, $3, p_after_applied_at => $4, p_after_job_id => $5)",
      [alice, limit, name, after?.[0] ?? null, after?.[1] ?? null],
    )
  ).rows;
}

// The job ids of Alice's matches in a view.
async function viewIds(name: string) {
  return (await client.query<{ job_id: string }>("select job_id from list_matches($1, 10, $2)", [alice, name])).rows.map((r) => r.job_id);
}

// The test's jobs in the feed, leaving out those graded for exclude.
async function feedIds(exclude: string | null) {
  return (
    await client.query<{ job_id: string }>("select job_id from feed_jobs(100000, p_words => $1, p_exclude_user => $2)", [
      [`(^|\\W)${title}`],
      exclude,
    ])
  ).rows
    .map((r) => r.job_id)
    .sort();
}

async function feedPage(limit: number, after: [Date, string] | null = null) {
  return (
    await client.query<{ job_id: string; is_fresh: boolean; posted_at: Date }>(
      "select job_id, is_fresh, posted_at from feed_jobs($1, $2, $3)",
      [limit, after?.[0] ?? null, after?.[1] ?? null],
    )
  ).rows;
}

// Runs list_matches and the feed's functions against the database inside a transaction that is rolled back.
describe("matching SQL functions", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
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
      `insert into job_matches (user_id, job_id, match_score) values ($1, $2, 90), ($1, $3, 70), ($1, $4, 70), ($5, $6, 99)`,
      [alice, jobs.inState, jobs.remote, jobs.unknown, bob, jobs.elsewhere],
    );
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  it("lists only the user's matches, best score first, then by job id", async () => {
    assert.deepEqual(
      (await list(alice, 10)).map((r) => r.job_id),
      [jobs.inState, ...tied()],
    );
    assert.deepEqual(
      (await list(bob, 10)).map((r) => r.job_id),
      [jobs.elsewhere],
    );
  });

  it("pages from a row without repeating or skipping one, through tied scores", async () => {
    const [first] = await list(alice, 1);
    const [second] = await list(alice, 1, [first!.match_score, first!.job_id]);
    const [third] = await list(alice, 1, [second!.match_score, second!.job_id]);
    assert.deepEqual(
      [first, second, third].map((r) => r!.job_id),
      [jobs.inState, ...tied()],
    );
    assert.deepEqual(await list(alice, 1, [third!.match_score, third!.job_id]), []);
  });

  it("splits matches into open and applied views, keeps applied ones out of the open view, and pages applied by date", async () => {
    await client.query("savepoint views");
    try {
      await client.query("update job_matches set applied_at = $3 where user_id = $1 and job_id = $2", [alice, jobs.inState, "2026-12-01"]);
      await client.query("update job_matches set applied_at = $3 where user_id = $1 and job_id = $2", [alice, jobs.remote, "2026-12-02"]);
      assert.deepEqual(
        (await appliedView("open")).map((r) => r.job_id),
        [jobs.unknown],
      );
      assert.deepEqual(
        (await appliedView("applied")).map((r) => r.job_id),
        [jobs.remote, jobs.inState],
      );
      const [first] = await appliedView("applied", 1);
      assert.deepEqual(
        (await appliedView("applied", 10, [first!.applied_at!.toISOString(), first!.job_id])).map((r) => r.job_id),
        [jobs.inState],
      );
      assert.deepEqual(await appliedView("anything else"), []);
    } finally {
      await client.query("rollback to savepoint views");
    }
  });

  it("leaves a row kept only for its feedback out of Yours, Applied and the counts, its job in More roles", async () => {
    await client.query("savepoint feedback");
    try {
      await client.query(
        "update job_matches set match_score = null, seen_count = 2, feedback_at = now() where user_id = $1 and job_id = $2",
        [alice, jobs.unknown],
      );
      assert.ok(!(await viewIds("yours")).includes(jobs.unknown!));
      assert.ok(!(await viewIds("applied")).includes(jobs.unknown!));
      const { rows } = await client.query("select yours::int, more::int, applied::int from match_view_counts($1)", [alice]);
      const all = (await client.query<{ n: number }>("select count(*)::int as n from jobs")).rows[0]!.n;
      assert.deepEqual(rows, [{ yours: 2, more: all - 2, applied: 0 }]);
      const more = await client.query("select job_id from feed_jobs(100000, p_exclude_user => $1) where job_id = $2", [
        alice,
        jobs.unknown,
      ]);
      assert.equal(more.rowCount, 1, "its job is in More roles");
      const cards = await client.query("select job_id from match_cards($1, $2)", [alice, [jobs.unknown]]);
      assert.equal(cards.rowCount, 0);
    } finally {
      await client.query("rollback to savepoint feedback");
    }
  });

  it("lists every graded match not applied to in Yours, whatever its score, and counts the feed's other jobs as More roles", async () => {
    await client.query("savepoint bands");
    try {
      await client.query("update job_matches set match_score = 12 where user_id = $1 and job_id = $2", [alice, jobs.unknown]);
      await client.query("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [alice, jobs.remote]);
      assert.deepEqual(await viewIds("yours"), [jobs.inState, jobs.unknown]);
      assert.deepEqual(await viewIds("more"), []);
      assert.deepEqual(await viewIds("applied"), [jobs.remote]);
      const others = (
        await client.query<{ n: number }>(
          "select count(*)::int as n from jobs j where j.id not in (select job_id from job_matches where user_id = $1)",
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
    const all = Object.values(jobs).sort();
    assert.deepEqual(await feedIds(null), all);
    assert.deepEqual(await feedIds(alice), [jobs.elsewhere]);
    assert.deepEqual(
      await feedIds(bob),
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
      const first = await feedPage(20);
      assert.deepEqual(
        first.map((r) => [r.job_id, r.is_fresh]),
        posted.slice(0, 20).map((id) => [id, true]),
      );
      const last = first.at(-1)!;
      const [next] = await feedPage(1, [last.posted_at, last.job_id]);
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

  it("keeps applied_at when a match is graded again in place", async () => {
    await client.query("savepoint regrade");
    try {
      await client.query("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [alice, jobs.remote]);
      await client.query(
        `insert into job_matches (user_id, job_id, match_score) values ($1, $2, 64), ($1, $3, 64)
         on conflict (user_id, job_id) do update set match_score = excluded.match_score`,
        [alice, jobs.inState, jobs.remote],
      );
      const { rows } = await client.query(
        "select match_score, applied_at is not null as applied from job_matches where user_id = $1 and job_id = $2",
        [alice, jobs.remote],
      );
      assert.deepEqual(rows, [{ match_score: 64, applied: true }]);
    } finally {
      await client.query("rollback to savepoint regrade");
    }
  });
});

async function stale(client: pg.Client, user: string) {
  return (await client.query<{ s: boolean }>("select matches_stale($1) as s", [user])).rows[0]!.s;
}

// The user's last run read the jobs this long after the newest job change or saved model.
function scoredAfterNewest(client: pg.Client, user: string, interval: string) {
  return client.query(
    `update profiles set scored_state = jsonb_build_object('key', 'k', 'at', greatest(
       (select max(changed_at) from jobs), (select max(trained_at) from match_models), '-infinity') + $2::interval)
     where id = $1`,
    [user, interval],
  );
}

// matches_stale against the database, inside a transaction that is rolled back.
describe("matches_stale", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("begin");
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  it("is false for a user without a confirmed profile", async () => {
    assert.equal(await stale(client, user), false);
    assert.equal((await client.query("select matches_stale($1) as s", [randomUUID()])).rows[0].s, false);
  });

  it("is true for a confirmed user never scored in full, or whose last full run failed", async () => {
    await client.query(
      "update profiles set level = 'mid', wanted_roles = '{Nurse}', role_summaries = '{NULL}', scored_state = null where id = $1",
      [user],
    );
    assert.equal(await stale(client, user), true);
  });

  it("is false when nothing changed since their last run read the jobs, and true once a job did", async () => {
    await scoredAfterNewest(client, user, "1 second");
    assert.equal(await stale(client, user), false);
    await scoredAfterNewest(client, user, "-1 second");
    assert.equal(await stale(client, user), true);
  });

  it("is true once a newer match model is saved", async () => {
    await scoredAfterNewest(client, user, "1 second");
    await client.query(
      `insert into match_models (version, trained_at, starting_point, weights)
       values ((select coalesce(max(version), 0) + 1 from match_models), now() + interval '1 hour', 0, '{}')`,
    );
    assert.equal(await stale(client, user), true);
  });
});

describe("a scoring run's time (RUN_AT)", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("is before the changed_at of a job saved by a transaction that started before the run and commits after it", async () => {
    const { RUN_AT } = await import("../shortlist.js");
    const writer = new pg.Client({ connectionString: DATABASE_URL });
    const scorer = new pg.Client({ connectionString: DATABASE_URL });
    await Promise.all([writer.connect(), scorer.connect()]);
    try {
      await writer.query("begin");
      await writer.query("create temp table written (id int)"); // a writing transaction, idle while the run reads
      const { now: changedAt } = (await writer.query<{ now: Date }>("select now()")).rows[0]!;
      const { at } = (await scorer.query<{ at: Date }>(`select ${RUN_AT} as at`)).rows[0]!;
      assert.ok(at < changedAt, `run at ${at.toISOString()} is not before ${changedAt.toISOString()}`);
      await writer.query("rollback");
      const reader = new pg.Client({ connectionString: DATABASE_URL });
      await reader.connect();
      try {
        await reader.query("begin");
        const { now: readAt } = (await reader.query<{ now: Date }>("select now()")).rows[0]!;
        const { at: afterReader } = (await scorer.query<{ at: Date }>(`select ${RUN_AT} as at`)).rows[0]!;
        // An idle reader isn't waited for (another test's writer may be, so only this one is checked).
        assert.notEqual(afterReader.getTime(), readAt.getTime() - 1);
        await reader.query("rollback");
      } finally {
        await reader.end();
      }
    } finally {
      await Promise.all([writer.end(), scorer.end()]);
    }
  });
});
