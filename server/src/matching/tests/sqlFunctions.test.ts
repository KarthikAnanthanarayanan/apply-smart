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
});
