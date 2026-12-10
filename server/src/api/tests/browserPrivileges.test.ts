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
      await client.query("insert into profiles (id, level, wanted_roles, role_summaries) values ($1, 'mid', '{Nurse}', '{null}')", [id]);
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

  it("reads nothing straight from the database, its own matches included: the API reads it", async () => {
    for (const table of ["job_matches", "profiles", "resumes", "companies", "jobs", "role_summaries", "title_embeddings", "match_models"])
      assert.match((await attempt(`select 1 from ${table} limit 1`)) ?? "", /permission denied/, table);
  });

  it("can't write its profile, roles or matches, which only the API does", async () => {
    assert.match((await attempt("update profiles set level = 'senior' where id = $1", [user])) ?? "", /permission denied/);
    assert.match((await attempt("update profiles set wanted_roles = '{x}' where id = $1", [user])) ?? "", /permission denied/);
    assert.match((await attempt("update job_matches set applied_at = now() where user_id = $1", [user])) ?? "", /permission denied/);
    assert.match((await attempt("insert into profiles (id) values ($1)", [randomUUID()])) ?? "", /permission denied/);
  });
});

describe("a table or function a later migration adds", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("gets no browser grants unless the migration gives them (a function's PUBLIC grant is still the migration's to revoke)", async () => {
    const client = new pg.Client({ connectionString: DATABASE_URL });
    await client.connect();
    try {
      await client.query("begin");
      await client.query("create table public.privileges_probe (id int generated always as identity)");
      await client.query("create function public.privileges_probe_fn() returns int language sql as 'select 1'");
      await client.query("revoke all on function public.privileges_probe_fn() from public");
      const { rows } = await client.query(
        `select r.role,
                has_table_privilege(r.role, 'public.privileges_probe', 'select, insert, update, delete') as table_access,
                has_function_privilege(r.role, 'public.privileges_probe_fn()', 'execute') as function_access,
                has_sequence_privilege(r.role, pg_get_serial_sequence('public.privileges_probe', 'id'), 'usage') as sequence_access
         from unnest(array['anon', 'authenticated']) as r(role)`,
      );
      for (const row of rows)
        assert.deepEqual(row, { role: row.role, table_access: false, function_access: false, sequence_access: false });
    } finally {
      await client.query("rollback");
      await client.end();
    }
  });
});
