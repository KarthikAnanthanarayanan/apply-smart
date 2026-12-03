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
    const standard = (await client.query("insert into standard_titles (name) values ($1) returning id", [title])).rows[0].id;
    await client.query("insert into title_synonyms (title, standard_title_id, rank) values ($1, $2, 1)", [title, standard]);
    for (const [key, state, remote] of [
      ["inState", "Victoria", false],
      ["remote", null, true],
      ["unknown", null, false],
      ["elsewhere", "Queensland", false],
    ] as const) {
      const id = randomUUID();
      jobs[key] = id;
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, duplicate_key, title, state, remote, raw_data)
         values ($1::uuid, $2, 'Acme', $1::text, $1::text, $5, $3, $4, '{}')`,
        [id, company, state, remote, title],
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
      // Applied matches still count as matched, so they're never offered for scoring again.
      const { rows } = await client.query<{ id: string }>("select id from match_candidates($1, $2, 10)", [alice, [title]]);
      assert.deepEqual(
        rows.map((r) => r.id),
        [jobs.elsewhere],
      );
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

  it("offers jobs from the standard titles nearest the user's own, nearest first, never their own or ones they have", async () => {
    await client.query("savepoint related");
    try {
      // The test title's standard title points along x; "near" is close to it, "far" is not; each has one job.
      const dims = (
        await client.query("select atttypmod as d from pg_attribute where attrelid = 'standard_titles'::regclass and attname = 'embedding'")
      ).rows[0].d;
      const v = (x: number, y: number) => `[${[x, y, ...Array(dims - 2).fill(0)].join(",")}]`;
      const own = (await client.query("select standard_title_id as id from title_synonyms where title = $1", [title])).rows[0].id;
      await client.query("update standard_titles set embedding = $2 where id = $1", [own, v(1, 0)]);
      const made: Record<string, string> = {};
      for (const [name, x, y] of [
        ["near", 0.9, 0.1],
        ["far", 0.1, 0.9],
      ] as const) {
        const t = `test ${name} ${alice}`;
        const st = (await client.query("insert into standard_titles (name, embedding) values ($1, $2) returning id", [t, v(x, y)])).rows[0]
          .id;
        await client.query("insert into title_synonyms (title, standard_title_id, rank) values ($1, $2, 1)", [t, st]);
        made[name] = (
          await client.query(
            `insert into jobs (company_id, company_name, board_job_id, duplicate_key, title, raw_data)
             values ($1, 'Acme', $2, $2, $3, '{}') returning id`,
            [company, randomUUID(), t],
          )
        ).rows[0].id;
      }
      const related = async (limit: number) =>
        (await client.query<{ id: string }>("select id from related_candidates($1, $2, $3)", [alice, [title], limit])).rows.map(
          (r) => r.id,
        );
      const offered = await related(100000);
      assert.ok(offered.indexOf(made.near!) >= 0 && offered.indexOf(made.near!) < offered.indexOf(made.far!), "near before far");
      assert.ok(!Object.values(jobs).some((id) => offered.includes(id)), "never a job of the user's own title");
      assert.deepEqual(await related(1), [made.near]);

      // A related job the user already has isn't offered again.
      await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 40)", [alice, made.near]);
      assert.ok(!(await related(100000)).includes(made.near!));
    } finally {
      await client.query("rollback to savepoint related");
    }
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

  it("offers jobs in every state alike, newest first", async () => {
    await client.query("savepoint candidates");
    try {
      await client.query("delete from job_matches where user_id = $1", [alice]);
      const order = [jobs.elsewhere, jobs.unknown, jobs.inState, jobs.remote];
      for (const [i, id] of order.entries()) {
        await client.query("update jobs set last_updated = $2 where id = $1", [id, `2026-11-2${i}`]);
      }
      const { rows } = await client.query<{ id: string }>("select id from match_candidates($1, $2, 10)", [alice, [title]]);
      assert.deepEqual(
        rows.map((r) => r.id),
        order.reverse(),
      );
    } finally {
      await client.query("rollback to savepoint candidates");
    }
  });

  it("never offers a job the user already has a match for, which another user still gets", async () => {
    const candidates = async (userId: string) =>
      (await client.query<{ id: string }>("select id from match_candidates($1, $2, 10)", [userId, [title]])).rows.map((r) => r.id);
    assert.deepEqual(await candidates(alice), [jobs.elsewhere]);
    assert.deepEqual((await candidates(bob)).sort(), [jobs.inState, jobs.remote, jobs.unknown].sort());
  });

  // A 768-dimension vector pointing mostly along one axis, so cosine similarity is easy to set.
  const vector = (axis: number, lean = 0) =>
    `[${Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : i === 767 ? lean : 0)).join(",")}]`;

  it("offers every rank and the same title unmapped, closest first, and never a title that is only similar", async () => {
    await client.query("savepoint wider");
    try {
      await client.query("delete from job_matches where user_id = $1", [alice]);
      await client.query("delete from jobs where normalised_title = $1", [title]);
      const role = `wanted role ${alice}`;
      const other = (await client.query("insert into standard_titles (name) values ($1) returning id", [`other ${alice}`])).rows[0].id;
      await client.query(
        `insert into title_synonyms (title, standard_title_id, rank) values
         ($1, $3, 4), ($2, $3, 1)`,
        [role, `rank four job ${alice}`, other],
      );
      await client.query("insert into titles (title, embedding) values ($1, $3), ($2, $4), ($5, $6), ($7, $8)", [
        role,
        `similar job ${alice}`,
        vector(0),
        vector(0, 0.3),
        `different job ${alice}`,
        vector(1),
        `mapped similar ${alice}`,
        vector(0, 0.2),
      ]);
      await client.query(
        "insert into title_synonyms (title, standard_title_id, rank) values ($1, (select id from standard_titles where name = $2), 1)",
        [`mapped similar ${alice}`, title],
      );
      const add = async (jobTitle: string, updated: string) =>
        (
          await client.query(
            `insert into jobs (company_id, company_name, board_job_id, duplicate_key, title, raw_data, last_updated)
             values ($1, 'Acme', $2, $2, $3, '{}', $4) returning id`,
            [company, randomUUID(), jobTitle, updated],
          )
        ).rows[0].id as string;
      const sameOld = await add(role, "2026-11-01");
      const sameNew = await add(role, "2026-11-20");
      const rankFour = await add(`rank four job ${alice}`, "2026-11-25");
      await add(`similar job ${alice}`, "2026-11-26");
      await add(`different job ${alice}`, "2026-11-27");
      await add(`mapped similar ${alice}`, "2026-11-28");

      const { rows } = await client.query<{ id: string; best_rank: number }>("select id, best_rank from match_candidates($1, $2, 10)", [
        alice,
        [role],
      ]);
      assert.deepEqual(
        rows.map((r) => [r.id, r.best_rank]),
        [
          [sameNew, 1],
          [sameOld, 1],
          [rankFour, 4],
        ],
      );
      const limited = await client.query("select id from match_candidates($1, $2, 2)", [alice, [role]]);
      assert.deepEqual(
        limited.rows.map((r) => r.id),
        [sameNew, sameOld],
      );
    } finally {
      await client.query("rollback to savepoint wider");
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

  it("finds job titles not in title_synonyms, leaving out those unmatched since the cutoff", async () => {
    await client.query("savepoint untagged");
    try {
      const untagged = `Untagged ${alice} `; // stored normalised, as untagged ${alice}
      for (const jobTitle of [untagged, `recently unmatched ${alice}`, `unmatched long ago ${alice}`]) await addJob(jobTitle);
      await client.query("insert into titles (title, unmatched_at) values ($1, '2026-11-30'), ($2, '2026-11-01')", [
        `recently unmatched ${alice}`,
        `unmatched long ago ${alice}`,
      ]);
      const { rows } = await client.query<{ title: string; unmatched_at: Date | null }>(
        "select * from untagged_titles('2026-11-23') where title like $1",
        [`%${alice}`],
      );
      assert.deepEqual(
        rows.map((r) => [r.title, r.unmatched_at?.toISOString().slice(0, 10) ?? null]),
        [
          [`unmatched long ago ${alice}`, "2026-11-01"],
          [`untagged ${alice}`, null],
        ],
      );
    } finally {
      await client.query("rollback to savepoint untagged");
    }
  });

  it("deletes only a removed role's matches, keeping applied ones and those a remaining role links, and offers them again once it's back", async () => {
    await client.query("savepoint removal");
    try {
      // "auditor" shares the standard title of the test title; "nurse" has its own.
      const auditor = `test auditor ${alice}`;
      const nurse = `test nurse ${alice}`;
      const standard = (await client.query("select standard_title_id as id from title_synonyms where title = $1", [title])).rows[0].id;
      await client.query("insert into title_synonyms (title, standard_title_id, rank) values ($1, $2, 1)", [auditor, standard]);
      const nurseStandard = (await client.query("insert into standard_titles (name) values ($1) returning id", [nurse])).rows[0].id;
      await client.query("insert into title_synonyms (title, standard_title_id, rank) values ($1, $2, 1)", [nurse, nurseStandard]);
      const nurseJobs: string[] = [];
      for (let i = 0; i < 2; i++) {
        const { rows } = await client.query(
          `insert into jobs (company_id, company_name, board_job_id, duplicate_key, title, raw_data)
           values ($1, 'Acme', $2, $2, $3, '{}') returning id`,
          [company, randomUUID(), nurse],
        );
        nurseJobs.push(rows[0].id);
      }
      await client.query(
        "insert into job_matches (user_id, job_id, match_score, applied_at) values ($1, $2, 80, null), ($1, $3, 81, now())",
        [alice, nurseJobs[0], nurseJobs[1]],
      );
      const matched = async (userId: string) =>
        (
          await client.query<{ job_id: string }>("select job_id from job_matches where user_id = $1 order by match_score", [userId])
        ).rows.map((r) => r.job_id);
      const before = await matched(alice);

      // Removing "auditor" keeps the test title's jobs, which "test title" still links.
      const { rows: kept } = await client.query("select remove_role_matches($1, $2, $3) as removed", [alice, [auditor], [title, nurse]]);
      assert.equal(kept[0].removed, 0);
      assert.deepEqual(await matched(alice), before);

      // Removing "nurse" deletes its unapplied match only, and nobody else's.
      const { rows: gone } = await client.query("select remove_role_matches($1, $2, $3) as removed", [alice, [nurse], [title]]);
      assert.equal(gone[0].removed, 1);
      assert.deepEqual(
        await matched(alice),
        before.filter((id) => id !== nurseJobs[0]),
      );
      assert.deepEqual(await matched(bob), [jobs.elsewhere]);

      // Adding "nurse" back offers its deleted job for scoring again, and not the applied one.
      const { rows } = await client.query<{ id: string }>("select id from match_candidates($1, $2, 10)", [alice, [nurse]]);
      assert.deepEqual(
        rows.map((r) => r.id),
        [nurseJobs[0]],
      );
    } finally {
      await client.query("rollback to savepoint removal");
    }
  });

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
