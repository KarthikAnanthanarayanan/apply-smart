import "../../../database/env.js";
import pg from "pg";
import { requireEnv } from "./env.js";

// A direct connection to the database (DATABASE_URL), for the statements Supabase's API can't send: the
// scoring SQL, NOTIFY and the saves that go with them. Opened on first use; idle connections don't keep a script running.
let pool: pg.Pool | undefined;

// Connections the worker's scoring runs share at most: up to four runs at once (worker/index.ts), each its statement
// and then its saves. Production's DATABASE_URL is Supabase's session pooler, whose fixed pool every process's
// connections (these, pg-boss's, the API's LISTEN) share; worker/tests/queues.test.ts keeps them all under it.
export const SCORING_CONNECTIONS = 6;

function databasePool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL")[0], max: SCORING_CONNECTIONS, allowExitOnIdle: true });
    // An idle connection the pooler or a restart drops is an error event, which would end the process unheard. The pool
    // has already let that connection go; the next query opens another.
    pool.on("error", (err) => console.error(`Database connection lost: ${err.message}`));
  }
  return pool;
}

// Runs one statement with the planner told parallel workers cost nothing to start, so it reads a big table with every
// worker the database allows instead of judging the table too small.
export async function queryInParallel<R extends object>(text: string, values: unknown[]): Promise<{ rows: R[] }> {
  const client = await databasePool().connect();
  let broken = false;
  try {
    await client.query("begin; set local parallel_setup_cost = 0; set local parallel_tuple_cost = 0");
    const result = await client.query<R>(text, values);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(() => (broken = true));
    throw err;
  } finally {
    client.release(broken); // a connection that can't even roll back isn't handed out again
  }
}

export async function query<R extends object>(text: string, values: unknown[]): Promise<{ rows: R[] }> {
  return databasePool().query<R>(text, values);
}

export async function closeDatabasePool(): Promise<void> {
  const open = pool;
  pool = undefined;
  await open?.end();
}
