import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";

const { DATABASE_URL } = process.env;

// What a signed-in browser can do straight through the Data API, as the authenticated role, inside a transaction that
// is rolled back.
describe("browser privileges", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const other = randomUUID();
  let job = "";

  before(async () => {
    await client.connect();
    await client.query("begin");
    for (const id of [user, other]) {
      await client.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.test`]);
      await client.query("insert into profiles (id, level) values ($1, 'mid')", [id]);
      await client.query("insert into user_role_summaries (user_id, role_title, position) values ($1, 'Nurse', 0)", [id]);
    }
    const company = (
      await client.query("insert into companies (name, job_board, company_board_id) values ('Acme', 'lever', $1) returning id", [
        `test-${user}`,
      ])
    ).rows[0].id;
    job = (
      await client.query("insert into jobs (company_id, board_job_id, duplicate_key, title) values ($1, 'j1', $2, 'Nurse') returning id", [
        company,
        `test-${user}`,
      ])
    ).rows[0].id;
    await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $3, 80), ($2, $3, 60)", [user, other, job]);
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
    await client.query("set local role authenticated");
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  // Each attempt in a savepoint, so a refused one doesn't abort the transaction.
  async function attempt(sql: string, params: unknown[] = []): Promise<string | null> {
    await client.query("savepoint attempt");
    try {
      await client.query(sql, params);
      await client.query("release savepoint attempt");
      return null;
    } catch (err) {
      await client.query("rollback to savepoint attempt");
      return (err as Error).message;
    }
  }

  it("reads its own matches, for Realtime, and nobody else's", async () => {
    const { rows } = await client.query("select user_id, match_score from job_matches where job_id = $1", [job]);
    assert.deepEqual(rows, [{ user_id: user, match_score: 80 }]);
  });

  it("reads nothing else straight from the database: the API reads it", async () => {
    for (const table of ["profiles", "user_role_summaries", "resumes", "companies", "jobs", "role_summaries"])
      assert.match((await attempt(`select 1 from ${table} limit 1`)) ?? "", /permission denied/, table);
    assert.match((await attempt("select text_array('[]'::jsonb)")) ?? "", /permission denied/);
  });

  it("can't write its profile or roles, which only the API does", async () => {
    assert.match((await attempt("update profiles set level = 'senior' where id = $1", [user])) ?? "", /permission denied/);
    assert.match(
      (await attempt("insert into user_role_summaries (user_id, role_title, position) values ($1, 'x', 1)", [user])) ?? "",
      /permission denied/,
    );
    assert.match((await attempt("insert into profiles (id) values ($1)", [randomUUID()])) ?? "", /permission denied/);
  });
});
