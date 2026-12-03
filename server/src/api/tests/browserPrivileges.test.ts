import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

// What a signed-in browser can do straight through the Data API, as the authenticated role, inside a transaction that
// is rolled back.
describe("browser privileges", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("begin");
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, wanted_roles) values ($1, '{Nurse}')", [user]);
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

  it("reads its own profile", async () => {
    const { rows } = await client.query("select wanted_roles from profiles where id = $1", [user]);
    assert.deepEqual(rows, [{ wanted_roles: ["Nurse"] }]);
  });

  it("can't write its profile, which only the API does", async () => {
    assert.match((await attempt("update profiles set wanted_roles = '{x}' where id = $1", [user])) ?? "", /permission denied/);
    assert.match((await attempt("insert into profiles (id) values ($1)", [randomUUID()])) ?? "", /permission denied/);
  });
});
