import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";
import { ingestCompany, type Company } from "../ingestJobs.js";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

describe("a job two companies' boards share", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const users = [randomUUID(), randomUUID()];
  const companies: Record<"a" | "b", Company> = {
    a: { id: "", name: `Shared Test A ${run}`, job_board: "greenhouse", company_board_id: `test-shared-a-${run}` },
    b: { id: "", name: `Shared Test B ${run}`, job_board: "greenhouse", company_board_id: `test-shared-b-${run}` },
  };
  const listed: Record<string, Record<string, unknown>[]> = {};
  const sharedTitle = `Shared Engineer ${run}`;
  const realFetch = globalThis.fetch;

  const posting = (id: number, internalId: number, title: string) => ({
    id,
    internal_job_id: internalId,
    title,
    company_name: "Shared Test",
    location: { name: "Sydney, NSW" },
    updated_at: new Date().toISOString(),
    absolute_url: `https://example.com/jobs/${id}`,
    content: "&lt;p&gt;Build things.&lt;/p&gt;",
  });

  const sharedRows = async () =>
    (
      await client.query<{ id: string; company_id: string }>(
        "select id, company_id from jobs where company_id = any($1) and title = $2",
        [[companies.a.id, companies.b.id], sharedTitle],
      )
    ).rows;

  const matchesOf = async (jobId: string) =>
    (await client.query<{ user_id: string; status: string | null }>("select user_id, status from job_matches where job_id = $1 order by user_id", [jobId])).rows;

  const night = async (order: ("a" | "b")[]) => {
    for (const key of order) assert.deepEqual(await ingestCompany(companies[key]), [], `${key} synced with errors`);
  };

  before(async () => {
    await client.connect();
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const [, board] = url.match(/^https:\/\/boards-api\.greenhouse\.io\/v1\/boards\/([^/?]+)\/jobs/) ?? [];
      if (board) return Response.json({ jobs: listed[decodeURIComponent(board)] ?? [] });
      return realFetch(input, init);
    }) as typeof fetch;
    for (const user of users) {
      await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
      await client.query("insert into profiles (id) values ($1)", [user]);
    }
    for (const company of Object.values(companies)) {
      company.id = (
        await client.query<{ id: string }>(
          "insert into companies (name, job_board, company_board_id) values ($1, $2, $3) returning id",
          [company.name, company.job_board, company.company_board_id],
        )
      ).rows[0]!.id;
    }
  });

  afterEach(() => {
    for (const key of Object.keys(listed)) delete listed[key];
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await client.query("delete from companies where id = any($1)", [[companies.a.id, companies.b.id]]);
    await client.query("delete from title_synonyms where title = $1", [sharedTitle.toLowerCase()]);
    await client.query("delete from auth.users where id = any($1)", [users]);
    await client.end();
  });

  it("keeps its id and its matches, a saved one included, whichever company syncs first each night", async () => {
    listed[companies.a.company_board_id] = [posting(101, 9001, sharedTitle), posting(102, 9002, "Only On A")];
    listed[companies.b.company_board_id] = [posting(201, 9001, sharedTitle)];
    await night(["a", "b"]);
    const [row] = await sharedRows();
    assert.ok(row);
    await client.query(
      "insert into job_matches (user_id, job_id, match_score, gemini_reasons, gemini_checks, status) values ($1, $3, 80, '{}', '{}', 'saved'), ($2, $3, 60, '{}', '{}', null)",
      [users[0], users[1], row.id],
    );

    for (const order of [["b", "a"], ["a", "b"], ["b", "a"]] as const) {
      await night([...order]);
      const rows = await sharedRows();
      assert.equal(rows.length, 1, `one row after ${order.join(" then ")}`);
      assert.equal(rows[0]!.id, row.id, `same id after ${order.join(" then ")}`);
      assert.deepEqual(
        (await matchesOf(row.id)).map((match) => match.status),
        users[0]! < users[1]! ? ["saved", null] : [null, "saved"],
      );
    }
  });

  it("keeps its id and matches when the company it was last saved under stops listing it first", async () => {
    const [row] = await sharedRows();
    assert.ok(row);
    const owner = row.company_id === companies.a.id ? "a" : "b";
    const other = owner === "a" ? "b" : "a";
    listed[companies[owner].company_board_id] = [posting(owner === "a" ? 102 : 202, 9100, `Still On ${owner}`)];
    listed[companies[other].company_board_id] = [posting(other === "a" ? 101 : 201, 9001, sharedTitle)];
    await night([owner, other]);
    const rows = await sharedRows();
    assert.deepEqual(rows.map((r) => r.id), [row.id]);
    assert.equal(rows[0]!.company_id, companies[other].id);
    assert.equal((await matchesOf(row.id)).length, 2);
  });

  it("is closed, for cleansing to delete, once no company lists it", async () => {
    const [row] = await sharedRows();
    await night(["a", "b"]);
    const { rows } = await client.query<{ closed_at: Date | null }>("select closed_at from jobs where id = $1", [row!.id]);
    assert.ok(rows[0]?.closed_at);
    await client.query("insert into title_synonyms (title, standard_title_id, rank) select $1, id, 1 from standard_titles limit 1", [sharedTitle.toLowerCase()]);
    const candidates = await client.query("select id from match_candidates($1, array[$2], 'New South Wales', 5, 1000) where id = $3", [users[0], sharedTitle.toLowerCase(), row!.id]);
    assert.equal(candidates.rowCount, 0);
  });
});
