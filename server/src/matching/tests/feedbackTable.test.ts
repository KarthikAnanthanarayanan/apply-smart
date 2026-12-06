import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { deleteFeedbackBefore, recordJobOutcome, recordJobsSeen } from "../../../../database/queries/feedback.js";

const { DATABASE_URL } = process.env;

// Against the database (job_matches' feedback, migration 0105), through the API's own calls: a user committed with 25
// matches on open jobs, deleted after (their feedback goes with them). outcome is read as retraining reads it.
describe("job_matches' feedback", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  let jobs: string[] = []; // in their Yours order: jobs[0] is first
  const rows = async () =>
    (
      await client.query<{ job_id: string; best_pos: number | null; seen_count: number; outcome: number }>(
        `select job_id, best_pos, seen_count, case when applied_at is not null then 1 when taken_back then -1 else 0 end as outcome
         from job_matches where user_id = $1 and feedback_at is not null`,
        [user],
      )
    ).rows;
  const rowOf = async (jobId: string) => (await rows()).find((row) => row.job_id === jobId);

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, level) values ($1, 'mid')", [user]);
    jobs = (await client.query<{ id: string }>("select id from jobs order by id limit 25")).rows.map((row) => row.id);
    await client.query(
      `insert into job_matches (user_id, job_id, match_score, scored_at)
       select $1, job, 99 - n::int, now() from unnest($2::uuid[]) with ordinality as t (job, n)`,
      [user, jobs],
    );
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  it("keeps one row per user and job however many times it's seen, at its best place, only in the top 20", async () => {
    assert.equal(await recordJobsSeen(user, jobs), 20); // the 5 below the top 20 aren't recorded
    await client.query("update job_matches set match_score = 50 where user_id = $1 and job_id = $2", [user, jobs[2]]); // drops to last
    assert.equal(await recordJobsSeen(user, jobs.slice(0, 5)), 4); // jobs[2] is 25th now
    await recordJobsSeen(user, [jobs[0]!]);
    const all = await rows();
    assert.equal(all.length, 20);
    assert.deepEqual(await rowOf(jobs[0]!), { job_id: jobs[0], best_pos: 1, seen_count: 3, outcome: 0 });
    assert.deepEqual(await rowOf(jobs[2]!), { job_id: jobs[2], best_pos: 3, seen_count: 1, outcome: 0 }); // its best place
    assert.equal(await rowOf(jobs[22]!), undefined);
  });

  it("records Apply and then Undo on the same row, Apply at its place in Yours", async () => {
    const job = jobs[21]!; // 22nd, never seen
    await client.query("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [user, job]);
    await recordJobOutcome(user, job, 1);
    assert.deepEqual(await rowOf(job), { job_id: job, best_pos: 21, seen_count: 0, outcome: 1 }); // jobs[2] moved below it
    await client.query("update job_matches set applied_at = null where user_id = $1 and job_id = $2", [user, job]);
    await recordJobOutcome(user, job, -1);
    assert.deepEqual(await rowOf(job), { job_id: job, best_pos: 21, seen_count: 0, outcome: -1 });
    await recordJobOutcome(user, randomUUID(), 1); // no such job: nothing
    assert.equal((await rows()).length, 21);
  });

  it("forgets feedback not updated since a time: a match keeps its row, one held only for feedback goes", async () => {
    await client.query("update job_matches set feedback_at = now() - interval '91 days' where user_id = $1 and job_id = any ($2)", [
      user,
      jobs.slice(0, 3),
    ]);
    await client.query("update job_matches set match_score = null where user_id = $1 and job_id = $2", [user, jobs[0]]);
    const forgotten = await deleteFeedbackBefore(new Date(Date.now() - 90 * 24 * 60 * 60_000).toISOString());
    assert.ok(forgotten >= 3);
    assert.equal((await rows()).length, 18);
    const left = await client.query("select job_id, seen_count, best_pos from job_matches where user_id = $1 and job_id = any ($2)", [
      user,
      jobs.slice(0, 3),
    ]);
    assert.deepEqual(left.rows.map((row) => row.job_id).sort(), jobs.slice(1, 3).sort(), "the unscored row went, the matches stayed");
    assert.ok(left.rows.every((row) => row.seen_count === 0 && row.best_pos === null));
  });

  it("can't be read or written from the browser", async () => {
    const { rows: grants } = await client.query(
      `select grantee, privilege_type from information_schema.role_table_grants
       where table_name = 'job_matches' and grantee in ('anon', 'authenticated')`,
    );
    assert.deepEqual(grants, []);
    const { rows: rls } = await client.query("select relrowsecurity from pg_class where relname = 'job_matches'");
    assert.equal(rls[0].relrowsecurity, true);
  });
});
