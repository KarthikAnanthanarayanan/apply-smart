import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";

const { DATABASE_URL } = process.env;

// Runs the real queries through Supabase, so it can't sit in a rolled-back transaction: the throwaway user it makes
// (with their profile and matches) is deleted afterwards whatever happens.
describe("applied history", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const other = randomUUID();
  const removedRole = `removed role ${user.slice(0, 8)}`;
  let jobs: string[] = [];

  before(async () => {
    await client.connect();
    jobs = (await client.query<{ id: string }>("select id from jobs where title_embedding is not null order by id limit 3")).rows.map(
      (r) => r.id,
    );
    // The removed role is the user's only title, so it's the nearest every job's title.
    await client.query("insert into custom_titles (title, embedding) select $1, title_embedding from jobs where id = $2", [
      removedRole,
      jobs[0],
    ]);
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
    await client.query("delete from custom_titles where title = $1", [removedRole]);
    await client.end();
  });

  it("removes only the removed role's matches the user hasn't applied to, and nobody else's", async () => {
    const { removeTitleMatches, countMatchViews } = await import("../../../../database/queries/matches.js");
    const views = async (id: string) => {
      const { yours, applied } = await countMatchViews(id);
      return { yours, applied };
    };
    assert.deepEqual(await views(user), { yours: 2, applied: 1 });
    assert.equal(await removeTitleMatches(user, [removedRole], [], 0.75), 2);
    const left = await client.query<{ job_id: string; applied_at: Date | null }>(
      "select job_id, applied_at from job_matches where user_id = $1",
      [user],
    );
    assert.deepEqual(
      left.rows.map((r) => r.job_id),
      [jobs[0]],
    );
    assert.notEqual(left.rows[0]!.applied_at, null);
    assert.deepEqual(await views(user), { yours: 0, applied: 1 });
    assert.deepEqual(await views(other), { yours: 1, applied: 0 });
  });

  it("marks and unmarks only the user's own match", async () => {
    const { setApplied } = await import("../../../../database/queries/matches.js");
    assert.equal(await setApplied(other, jobs[0]!, new Date().toISOString()), undefined);
    const at = await setApplied(other, jobs[1]!, "2026-12-04T01:02:03.000Z");
    assert.equal(new Date(at!).toISOString(), "2026-12-04T01:02:03.000Z");
    assert.equal(await setApplied(other, jobs[1]!, null), null);
    const mine = await client.query("select applied_at from job_matches where user_id = $1 and job_id = $2", [user, jobs[0]]);
    assert.notEqual(mine.rows[0].applied_at, null);
  });
});
