import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";

const { DATABASE_URL } = process.env;

// A user's Yours and Applied counts.
async function views(id: string) {
  const { countMatchViews } = await import("../../../../database/queries/matches.js");
  const { yours, applied } = await countMatchViews(id);
  return { yours, applied };
}

// Runs the real queries through Supabase, so it can't sit in a rolled-back transaction: the throwaway user it makes
// (with their profile and matches) is deleted afterwards whatever happens.
describe("applied history", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const other = randomUUID();
  let jobs: string[] = [];

  before(async () => {
    await client.connect();
    jobs = (await client.query<{ id: string }>("select id from jobs where summary_embedding is not null order by id limit 3")).rows.map(
      (r) => r.id,
    );
    for (const id of [user, other]) {
      await client.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.test`]);
      await client.query("insert into profiles (id) values ($1)", [id]);
    }
    await client.query(
      `insert into job_matches (user_id, job_id, match_score, applied_at) values
       ($1, $2, 90, now()), ($1, $3, 80, null), ($1, $4, 70, null), ($5, $3, 60, null)`,
      [user, jobs[0], jobs[1], jobs[2], other],
    );
  });

  after(async () => {
    await client.query("delete from auth.users where id = any($1)", [[user, other]]);
    await client.end();
  });

  it("counts each user's Yours and Applied apart", async () => {
    assert.deepEqual(await views(user), { yours: 2, applied: 1 });
    assert.deepEqual(await views(other), { yours: 1, applied: 0 });
  });

  it("marks and unmarks only the user's own match", async () => {
    const { setApplied } = await import("../../../../database/queries/matches.js");
    const at = await setApplied(other, jobs[1]!, "2026-12-04T01:02:03.000Z");
    assert.equal(new Date(at!).toISOString(), "2026-12-04T01:02:03.000Z");
    assert.equal(await setApplied(other, jobs[1]!, null), null);
    const mine = await client.query("select applied_at from job_matches where user_id = $1 and job_id = $2", [user, jobs[0]]);
    assert.notEqual(mine.rows[0].applied_at, null);
  });

  it("saves a job the user has no match for to Applied without a score, and moving it back removes it", async () => {
    const { setApplied } = await import("../../../../database/queries/matches.js");
    const at = await setApplied(other, jobs[0]!, "2026-12-05T01:02:03.000Z");
    assert.equal(new Date(at!).toISOString(), "2026-12-05T01:02:03.000Z");
    const saved = await client.query("select match_score from job_matches where user_id = $1 and job_id = $2", [other, jobs[0]]);
    assert.equal(saved.rows[0].match_score, null);
    assert.equal(await setApplied(other, jobs[0]!, null), null);
    const gone = await client.query("select 1 from job_matches where user_id = $1 and job_id = $2", [other, jobs[0]]);
    assert.equal(gone.rowCount, 0);
    // The user's other match is only unmarked, never removed.
    assert.equal((await client.query("select 1 from job_matches where user_id = $1 and job_id = $2", [other, jobs[1]])).rowCount, 1);
  });

  it("doesn't save a job that doesn't exist", async () => {
    const { setApplied } = await import("../../../../database/queries/matches.js");
    assert.equal(await setApplied(other, randomUUID(), new Date().toISOString()), undefined);
  });
});
