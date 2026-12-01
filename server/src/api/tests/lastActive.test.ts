import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";
import { saveProfile } from "../../../../database/queries/profiles.js";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

// Migrations are applied by hand, so this waits for 0031 rather than failing on a database that doesn't have it yet.
async function migrated(): Promise<boolean> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query("select 1 from pg_proc where proname = 'touch_last_active'");
    return rows.length > 0;
  } finally {
    await client.end();
  }
}
const skip = !DATABASE_URL ? "DATABASE_URL isn't set" : !(await migrated()) && "migration 0031 isn't applied";

// touch_last_active against the database, inside a transaction that is rolled back.
describe("touch_last_active", { skip }, () => {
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

  const lastActive = async () =>
    (await client.query<{ last_active_at: Date | null }>("select last_active_at from profiles where id = $1", [user])).rows[0]!
      .last_active_at;
  const setLastActive = (sql: string) => client.query(`update profiles set last_active_at = ${sql} where id = $1`, [user]);

  it("stamps a user who has never been active", async () => {
    await setLastActive("null");
    await client.query("select touch_last_active($1)", [user]);
    assert.ok(await lastActive());
  });

  it("writes at most once every 20 hours, so a touch the API sends a day after its last is never ignored", async () => {
    await setLastActive("now() - interval '19 hours'");
    const before = await lastActive();
    await client.query("select touch_last_active($1)", [user]);
    assert.deepEqual(await lastActive(), before);

    await setLastActive("now() - interval '23 hours'");
    await client.query("select touch_last_active($1)", [user]);
    const { rows } = await client.query("select last_active_at > now() - interval '1 minute' as fresh from profiles where id = $1", [
      user,
    ]);
    assert.equal(rows[0].fresh, true);
  });

  it("does nothing for a user with no profile", async () => {
    await client.query("select touch_last_active($1)", [randomUUID()]);
  });

  it("can't be called by the browser", async () => {
    await client.query("savepoint browser");
    await client.query("set local role authenticated");
    await assert.rejects(client.query("select touch_last_active($1)", [user]), /permission denied/);
    await client.query("rollback to savepoint browser");
  });
});

describe("confirming a profile", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  it("counts as activity, so a profile confirmed before any upload is scored from the next night", async () => {
    await saveProfile(user, { wanted_roles: ["Nurse"], city: null, state: "Victoria", level: "mid" });
    const { rows } = await client.query("select last_active_at > now() - interval '1 minute' as fresh from profiles where id = $1", [user]);
    assert.equal(rows[0].fresh, true);
  });
});
