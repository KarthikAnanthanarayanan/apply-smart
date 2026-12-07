import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { ingestCompany, type Company } from "../ingestJobs.js";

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
      await client.query<{ id: string; company_id: string }>("select id, company_id from jobs where company_id = any($1) and title = $2", [
        [companies.a.id, companies.b.id],
        sharedTitle,
      ])
    ).rows;

  // The test users' matches only: a scoring run on the same database meanwhile can score the job for someone else.
  const matchesOf = async (jobId: string) =>
    (
      await client.query<{ user_id: string; match_score: number }>(
        "select user_id, match_score from job_matches where job_id = $1 and user_id = any($2) order by user_id",
        [jobId, users],
      )
    ).rows;

  // Each company as the night's dispatch reads it.
  const night = async (order: ("a" | "b")[]) => {
    for (const key of order) {
      const company = companies[key];
      company.emptied_at = (await client.query("select emptied_at::text from companies where id = $1", [company.id])).rows[0]!.emptied_at;
      assert.deepEqual(await ingestCompany(company), [], `${key} synced with errors`);
    }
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
        await client.query<{ id: string }>("insert into companies (name, job_board, company_board_id) values ($1, $2, $3) returning id", [
          company.name,
          company.job_board,
          company.company_board_id,
        ])
      ).rows[0]!.id;
    }
  });

  afterEach(() => {
    for (const key of Object.keys(listed)) delete listed[key];
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await client.query("delete from companies where id = any($1)", [[companies.a.id, companies.b.id]]);
    await client.query("delete from auth.users where id = any($1)", [users]);
    await client.end();
  });

  it("keeps its id and its matches whichever company syncs first each night", async () => {
    listed[companies.a.company_board_id] = [posting(101, 9001, sharedTitle), posting(102, 9002, "Only On A")];
    listed[companies.b.company_board_id] = [posting(201, 9001, sharedTitle)];
    await night(["a", "b"]);
    const [row] = await sharedRows();
    assert.ok(row);
    await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $3, 80), ($2, $3, 60)", [
      users[0],
      users[1],
      row.id,
    ]);

    for (const order of [
      ["b", "a"],
      ["a", "b"],
      ["b", "a"],
    ] as const) {
      await night([...order]);
      const rows = await sharedRows();
      assert.equal(rows.length, 1, `one row after ${order.join(" then ")}`);
      assert.equal(rows[0]!.id, row.id, `same id after ${order.join(" then ")}`);
      assert.deepEqual(
        (await matchesOf(row.id)).map((match) => match.match_score),
        users[0]! < users[1]! ? [80, 60] : [60, 80],
      );
    }
  });

  it("is deleted once no company lists it two nights running", async () => {
    await night(["a", "b"]);
    assert.equal((await sharedRows()).length, 1);
    await night(["a", "b"]);
    assert.deepEqual(await sharedRows(), []);
  });
});
