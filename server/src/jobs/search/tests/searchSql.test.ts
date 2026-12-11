import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";

const { DATABASE_URL } = process.env;

describe("job search SQL functions", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const tag = randomUUID();
  const company = `Acme ${tag}`;
  const agency = `Pearl Recruitment ${tag}`; // a recruitment agency: its jobs are shown like anyone's
  const user = randomUUID();
  const jobs: Record<string, string> = {};

  before(async () => {
    await client.connect();
    await client.query("begin");
    const companyId = (
      await client.query("insert into companies (name, job_board, company_board_id) values ($1, 'lever', $2) returning id", [
        company,
        `test-${tag}`,
      ])
    ).rows[0].id;
    for (const [key, title, state, workMode, updated] of [
      ["welder", `Welder ${tag}`, "Victoria", null, "2026-11-05"],
      ["grad", `Graduate Welder ${tag}`, "Queensland", null, "2026-11-04"],
      ["loose", `Loose Welder ${tag}`, "Victoria", null, "2026-11-03"],
      ["remote", `React Developer ${tag}`, null, "remote", "2026-11-02"],
      ["part", `Part-time React Tutor ${tag}`, "Victoria", null, "2026-11-01"],
    ] as const) {
      const id = randomUUID();
      jobs[key] = id;
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, duplicate_key, title, state, work_mode, raw_data, last_updated, posted_at)
         values ($1::uuid, $2, $3, $1::text, $1::text, $4, $5, $6, '{}', $7, $7)`,
        [id, companyId, company, title, state, workMode, updated],
      );
    }
    const agencyId = (
      await client.query("insert into companies (name, job_board, company_board_id) values ($1, 'jobadder', $2) returning id", [
        agency,
        `agency-${tag}`,
      ])
    ).rows[0].id;
    for (const [key, companyId, title, ago] of [
      ["freshGrad", null, `Graduate Analyst ${tag}`, "1 hour"],
      ["freshGrad2", null, `Junior Analyst ${tag}`, "2 hours"],
      ["agencyGrad", agencyId, `Graduate Recruiter ${tag}`, "90 minutes"],
    ] as const) {
      const id = randomUUID();
      jobs[key] = id;
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, duplicate_key, title, raw_data, last_updated)
         values ($1::uuid, coalesce($2::uuid, (select company_id from jobs where id = $5::uuid)), $3, $1::text, $1::text, $4, '{}', now() - $6::interval)`,
        [id, companyId, companyId ? agency : company, title, jobs.welder, ago],
      );
    }
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
    await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 90), ($1, $3, 80), ($1, $4, 70)", [
      user,
      jobs.welder,
      jobs.remote,
      jobs.part,
    ]);
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  const named = (args: Record<string, unknown>, from: number) => Object.keys(args).map((name, i) => `${name} => $${i + from}`);

  const feed = async (args: Record<string, unknown>, limit = 10) => {
    const sql = `select job_id from feed_jobs(${["$1", ...named(args, 2)].join(", ")})`;
    return (await client.query<{ job_id: string }>(sql, [limit, ...Object.values(args)])).rows.map((r) => r.job_id);
  };
  const count = async (args: Record<string, unknown>) => {
    const sql = `select feed_count(${named(args, 1).join(", ")}) as n`;
    return Number((await client.query(sql, Object.values(args))).rows[0].n);
  };
  const list = async (args: Record<string, unknown>) => {
    const sql = `select job_id from list_matches(${["$1", "10", ...named(args, 2)].join(", ")})`;
    return (await client.query<{ job_id: string }>(sql, [user, ...Object.values(args)])).rows.map((r) => r.job_id);
  };

  it("lists matching jobs newest posted first, jobs without a posting date last, and pages without repeats", async () => {
    const all = [jobs.welder, jobs.grad, jobs.loose, jobs.remote, jobs.part, jobs.freshGrad, jobs.agencyGrad, jobs.freshGrad2];
    assert.deepEqual(await feed({ p_words: [`(^|\\W)${tag}`] }), all);
    const paged: string[] = [];
    let cursor: { posted_at: string | null; last_updated: string; job_id: string } | null = null;
    for (let page = 0; page < 4; page++) {
      const sql = `select job_id, posted_at, last_updated from feed_jobs(2, p_after_posted => $1, p_after_updated => $2, p_after_id => $3, p_words => $4)`;
      const result: { job_id: string; posted_at: string | null; last_updated: string }[] = (
        await client.query(sql, [cursor?.posted_at ?? null, cursor?.last_updated ?? null, cursor?.job_id ?? null, [`(^|\\W)${tag}`]])
      ).rows;
      paged.push(...result.map((r) => r.job_id));
      if (result.length === 0) break;
      cursor = result.at(-1)!;
    }
    assert.deepEqual(paged, all);
    assert.equal(await count({ p_words: [`(^|\\W)${tag}`] }), 8);
  });

  it("shows a recruitment agency's job in every feed, the visitor's included, under the name it's attributed to", async () => {
    const card = async (sql: string, params: unknown[]) =>
      (await client.query<{ job_id: string; company: string }>(sql, params)).rows.find((r) => r.job_id === jobs.agencyGrad);
    const words = [`(^|\\W)${tag}`];
    // The visitor feed, and its count, found by the agency's name as well as the title.
    assert.equal((await card("select * from feed_jobs(10, p_words => $1)", [words]))?.company, agency);
    assert.equal(await count({ p_words: ["(^|\\W)pearl recruitment", `(^|\\W)${tag}`] }), 1);
    // A signed-in user's More roles: the jobs not graded for them.
    assert.equal((await card("select * from feed_jobs(10, p_words => $1, p_exclude_user => $2)", [words, user]))?.company, agency);
    await client.query("savepoint agency");
    try {
      // Yours, then Applied, once it's matched.
      await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 85)", [user, jobs.agencyGrad]);
      assert.equal((await card("select * from list_matches($1, 10, 'yours')", [user]))?.company, agency);
      assert.equal((await card("select * from match_cards($1, $2)", [user, [jobs.agencyGrad]]))?.company, agency);
      await client.query("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [user, jobs.agencyGrad]);
      assert.equal((await card("select * from list_matches($1, 10, 'applied')", [user]))?.company, agency);
    } finally {
      await client.query("rollback to savepoint agency");
    }
  });

  it("pages through the whole unfiltered feed in posting order without repeats", async () => {
    const rows = (await client.query("select job_id from feed_jobs(60)")).rows.map((r) => r.job_id);
    const paged: string[] = [];
    let cursor: { posted_at: string | null; last_updated: string; job_id: string } | null = null;
    for (let page = 0; page < 4; page++) {
      const sql =
        "select job_id, posted_at, last_updated from feed_jobs(15, p_after_posted => $1, p_after_updated => $2, p_after_id => $3)";
      const result: { job_id: string; posted_at: string | null; last_updated: string }[] = (
        await client.query(sql, [cursor?.posted_at ?? null, cursor?.last_updated ?? null, cursor?.job_id ?? null])
      ).rows;
      paged.push(...result.map((r) => r.job_id));
      cursor = result.at(-1)!;
    }
    assert.deepEqual(paged, rows);
  });

  it("needs every word in the title or company name", async () => {
    assert.deepEqual(await feed({ p_words: ["(^|\\W)react", `(^|\\W)${tag}`] }), [jobs.remote, jobs.part]);
    assert.deepEqual(await feed({ p_words: ["(^|\\W)acme", "(^|\\W)welder", `(^|\\W)${tag}`] }), [jobs.welder, jobs.grad, jobs.loose]);
    // A word matches from the start of a word only: "elder" isn't in "Welder".
    assert.deepEqual(await feed({ p_words: ["(^|\\W)weld", `(^|\\W)${tag}`] }), [jobs.welder, jobs.grad, jobs.loose]);
    assert.deepEqual(await feed({ p_words: ["(^|\\W)elder", `(^|\\W)${tag}`] }), []);
    assert.equal(await count({ p_words: ["(^|\\W)tutor", `(^|\\W)${tag}`] }), 1);
  });

  it("filters a user's matches the same way, best score first", async () => {
    assert.deepEqual(await list({}), [jobs.welder, jobs.remote, jobs.part]);
    assert.deepEqual(await list({ p_words: ["(^|\\W)react"] }), [jobs.remote, jobs.part]);
  });

  it("filters by state, work mode and employment type: any value within one, every one across them, remote in every state", async () => {
    await client.query("update jobs set employment_type = 'internship' where id = any($1::uuid[])", [[jobs.loose, jobs.remote]]);
    const words = [`(^|\\W)${tag}`];
    assert.deepEqual(await feed({ p_words: words, p_states: ["Victoria"] }), [jobs.welder, jobs.loose, jobs.remote, jobs.part]);
    assert.deepEqual(await feed({ p_words: words, p_states: ["Queensland", "Tasmania"] }), [jobs.grad, jobs.remote]);
    assert.deepEqual(await feed({ p_words: words, p_states: ["Victoria"], p_types: ["internship"] }), [jobs.loose, jobs.remote]);
    assert.deepEqual(await feed({ p_words: words, p_modes: ["remote"], p_types: ["internship", "graduate"] }), [jobs.remote]);
    assert.equal(await count({ p_words: words, p_states: ["Queensland"] }), 2);
    assert.deepEqual(await list({ p_states: ["Queensland"] }), [jobs.remote]);
    const counts = async (args: Record<string, unknown>) =>
      (
        await client.query(`select yours::int, applied::int from match_view_counts($1, ${named(args, 2).join(", ")})`, [
          user,
          ...Object.values(args),
        ])
      ).rows[0];
    assert.deepEqual(await counts({ p_types: ["internship"] }), { yours: 1, applied: 0 });
    assert.deepEqual(await counts({ p_states: ["Victoria"] }), { yours: 3, applied: 0 });
  });
});
