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
      await client.query("insert into companies (name, job_board, company_board_id) values ('Acme', 'lever', $1) returning id", [`test-${alice}`])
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
      `insert into job_matches (user_id, job_id, match_score, scored_at, status) values
       ($1, $2, 90, '2026-11-01', null), ($1, $3, 70, '2026-11-02', 'saved'), ($1, $4, 70, '2026-11-03', null), ($5, $6, 99, '2026-11-01', null)`,
      [alice, jobs.inState, jobs.remote, jobs.unknown, bob, jobs.elsewhere],
    );
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  const list = async (userId: string, status: string | null, limit: number, after: [number, string, string] | null = null) =>
    (
      await client.query<{ job_id: string; match_score: number; scored_at: Date }>(
        "select * from list_matches($1, $2, $3, $4, $5, $6)",
        [userId, status, limit, after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null],
      )
    ).rows;

  it("lists only the user's matches, best score first, then newest", async () => {
    assert.deepEqual((await list(alice, null, 10)).map((r) => r.job_id), [jobs.inState, jobs.unknown, jobs.remote]);
    assert.deepEqual((await list(bob, null, 10)).map((r) => r.job_id), [jobs.elsewhere]);
  });

  it("pages from a row without repeating or skipping one, through tied scores", async () => {
    const [first] = await list(alice, null, 1);
    const [second] = await list(alice, null, 1, [first!.match_score, first!.scored_at.toISOString(), first!.job_id]);
    const [third] = await list(alice, null, 1, [second!.match_score, second!.scored_at.toISOString(), second!.job_id]);
    assert.deepEqual([first, second, third].map((r) => r!.job_id), [jobs.inState, jobs.unknown, jobs.remote]);
    assert.deepEqual(await list(alice, null, 1, [third!.match_score, third!.scored_at.toISOString(), third!.job_id]), []);
  });

  it("filters by status, new meaning none yet", async () => {
    assert.deepEqual((await list(alice, "saved", 10)).map((r) => r.job_id), [jobs.remote]);
    assert.deepEqual((await list(alice, "new", 10)).map((r) => r.job_id), [jobs.inState, jobs.unknown]);
  });

  it("offers jobs in the user's state, then remote, then with an unknown state, never another state's", async () => {
    await client.query("savepoint candidates");
    try {
      await client.query("delete from job_matches where user_id = $1", [alice]);
      const { rows } = await client.query<{ id: string }>("select id from match_candidates($1, $2, 'Victoria', 1, 10)", [alice, [title]]);
      assert.deepEqual(rows.map((r) => r.id), [jobs.inState, jobs.remote, jobs.unknown]);
    } finally {
      await client.query("rollback to savepoint candidates");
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
      await client.query(
        "insert into titles (title, unmatched_at) values ($1, '2026-11-30'), ($2, '2026-11-01')",
        [`recently unmatched ${alice}`, `unmatched long ago ${alice}`],
      );
      const { rows } = await client.query<{ title: string; unmatched_at: Date | null }>(
        "select * from untagged_titles('2026-11-23') where title like $1",
        [`%${alice}`],
      );
      assert.deepEqual(
        rows.map((r) => [r.title, r.unmatched_at?.toISOString().slice(0, 10) ?? null]),
        [[`unmatched long ago ${alice}`, "2026-11-01"], [`untagged ${alice}`, null]],
      );
    } finally {
      await client.query("rollback to savepoint untagged");
    }
  });

  it("counts the jobs whose title has a standard title", async () => {
    await client.query("savepoint linked");
    try {
      const count = async () => Number((await client.query("select count_linked_jobs() as n")).rows[0].n);
      const before = await count();
      await addJob(title.toUpperCase());
      await addJob(`untagged ${alice}`);
      assert.equal(await count(), before + 1);
    } finally {
      await client.query("rollback to savepoint linked");
    }
  });
});
