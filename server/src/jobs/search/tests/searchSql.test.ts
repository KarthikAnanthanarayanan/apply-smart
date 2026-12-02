import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";
import { JOB_TYPES } from "../filters.js";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

describe("job search SQL functions", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const tag = randomUUID();
  const company = `Acme ${tag}`;
  const user = randomUUID();
  const jobs: Record<string, string> = {};
  let standard: string;
  let other: string;

  const vector = (axis: number, lean = 0) =>
    `[${Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : i === 767 ? lean : 0)).join(",")}]`;

  before(async () => {
    await client.connect();
    await client.query("begin");
    const companyId = (
      await client.query("insert into companies (name, job_board, company_board_id) values ($1, 'lever', $2) returning id", [
        company,
        `test-${tag}`,
      ])
    ).rows[0].id;
    standard = (
      await client.query("insert into standard_titles (name, embedding) values ($1, $2) returning id", [`welder ${tag}`, vector(0)])
    ).rows[0].id;
    other = (await client.query("insert into standard_titles (name, embedding) values ($1, $2) returning id", [`coder ${tag}`, vector(1)]))
      .rows[0].id;
    await client.query("insert into titles (title, embedding) values ($1, $3), ($2, $4)", [
      `welder ${tag}`,
      `nurse ${tag}`,
      vector(0, 0.1),
      vector(2),
    ]);
    await client.query(
      "insert into title_synonyms (title, standard_title_id, rank) values ($1, $3, 1), ($2, $4, 1), ($5, $3, 2), ($6, $3, 3)",
      [`welder ${tag}`, `nurse ${tag}`, standard, other, `graduate welder ${tag}`, `loose welder ${tag}`],
    );
    for (const [key, title, state, remote, updated] of [
      ["welder", `Welder ${tag}`, "Victoria", false, "2026-11-05"],
      ["grad", `Graduate Welder ${tag}`, "Queensland", false, "2026-11-04"],
      ["loose", `Loose Welder ${tag}`, "Victoria", false, "2026-11-03"],
      ["remote", `React Developer ${tag}`, null, true, "2026-11-02"],
      ["part", `Part-time React Tutor ${tag}`, "Victoria", false, "2026-11-01"],
    ] as const) {
      const id = randomUUID();
      jobs[key] = id;
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, duplicate_key, title, state, remote, raw_data, last_updated)
         values ($1::uuid, $2, $3, $1::text, $1::text, $4, $5, $6, '{}', $7)`,
        [id, companyId, company, title, state, remote, updated],
      );
    }
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
    await client.query(
      "insert into job_matches (user_id, job_id, match_score, scored_at) values ($1, $2, 90, '2026-11-01'), ($1, $3, 80, '2026-11-01'), ($1, $4, 70, '2026-11-01')",
      [user, jobs.welder, jobs.remote, jobs.part],
    );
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

  it("lists a company's jobs newest first and pages from a row without repeats", async () => {
    const all = [jobs.welder, jobs.grad, jobs.loose, jobs.remote, jobs.part];
    assert.deepEqual(await feed({ p_company: company.toUpperCase() }), all);
    const first = (await client.query("select job_id, last_updated from feed_jobs(2, p_company => $1)", [company])).rows;
    const rest = await feed({ p_company: company, p_after_updated: first[1].last_updated, p_after_id: first[1].job_id });
    assert.deepEqual([...first.map((r) => r.job_id), ...rest], all);
    assert.equal(await count({ p_company: company }), 5);
  });

  it("filters by a standard title through rank 1 and 2 synonyms only", async () => {
    assert.deepEqual(await feed({ p_company: company, p_standard_titles: [standard] }), [jobs.welder, jobs.grad]);
    assert.equal(await count({ p_company: company, p_standard_titles: [standard, other] }), 2);
  });

  it("filters by remote, state, title type and words, every filter at once", async () => {
    assert.deepEqual(await feed({ p_company: company, p_remote: true }), [jobs.remote]);
    assert.deepEqual(await feed({ p_company: company, p_state: "Victoria" }), [jobs.welder, jobs.loose, jobs.part]);
    assert.deepEqual(await feed({ p_company: company, p_title_patterns: [JOB_TYPES.graduate.pattern] }), [jobs.grad]);
    assert.deepEqual(await feed({ p_company: company, p_title_patterns: [JOB_TYPES["part-time"].pattern] }), [jobs.part]);
    assert.deepEqual(await feed({ p_words: ["%react%", `%${tag}%`] }), [jobs.remote, jobs.part]);
    assert.deepEqual(await feed({ p_words: ["%react%", "%acme%", `%${tag}%`], p_state: "Victoria" }), [jobs.part]);
    assert.equal(await count({ p_words: ["%react%", `%${tag}%`], p_remote: false }), 1);
  });

  it("filters a user's matches the same way, best score first", async () => {
    assert.deepEqual(await list({}), [jobs.welder, jobs.remote, jobs.part]);
    assert.deepEqual(await list({ p_words: ["%react%"] }), [jobs.remote, jobs.part]);
    assert.deepEqual(await list({ p_standard_titles: [standard] }), [jobs.welder]);
    assert.deepEqual(await list({ p_remote: true }), [jobs.remote]);
  });

  it("names the standard titles and companies a phrase means, leaving out a link far from its title", async () => {
    const { rows } = await client.query("select phrase, kind, id from search_phrases($1) order by kind, phrase", [
      [`welder ${tag}`, `nurse ${tag}`, `graduate welder ${tag}`, company.toLowerCase(), `nothing ${tag}`],
    ]);
    assert.deepEqual(
      rows.map((r) => [r.phrase, r.kind]),
      [
        [company.toLowerCase(), "company"],
        [`welder ${tag}`, "role"],
      ],
    );
    assert.equal(rows[1].id, standard);
  });
});
