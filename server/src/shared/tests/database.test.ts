import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, describe, it } from "node:test";
import pg from "pg";
import { closeDatabasePool, query } from "../database.js";

const { DATABASE_URL } = process.env;

describe("the database pool", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  after(() => closeDatabasePool());

  it("outlives an idle connection the database drops, and opens another for the next query", async () => {
    const { rows } = await query<{ pid: number }>("select pg_backend_pid() as pid", []);
    const admin = new pg.Client({ connectionString: DATABASE_URL });
    await admin.connect();
    const quiet = console.error;
    console.error = () => {};
    try {
      await admin.query("select pg_terminate_backend($1)", [rows[0]!.pid]);
      await sleep(200); // the dropped connection's error event arrives
    } finally {
      console.error = quiet;
      await admin.end();
    }
    const again = await query<{ one: number }>("select 1 as one", []);
    assert.equal(again.rows[0]!.one, 1);
  });
});
