import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { ingestCompany, type Company } from "../ingestJobs.js";

const { DATABASE_URL } = process.env;

describe("a board that lists no job while its jobs are stored", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const company: Company = { id: "", name: `Empty Listing Test ${run}`, job_board: "greenhouse", company_board_id: `test-empty-${run}` };
  let listed: Record<string, unknown>[] = [];
  const realFetch = globalThis.fetch;

  const posting = {
    id: 1,
    title: `Nurse ${run}`,
    company_name: company.name,
    location: { name: "Sydney, NSW" },
    updated_at: new Date().toISOString(),
    absolute_url: "https://example.com/jobs/1",
    content: "&lt;p&gt;Care for patients.&lt;/p&gt;",
  };

  const emptiedAt = async () =>
    (await client.query<{ emptied_at: string | null }>("select emptied_at::text from companies where id = $1", [company.id])).rows[0]!
      .emptied_at;
  const jobCount = async () => (await client.query("select id from jobs where company_id = $1", [company.id])).rows.length;

  // The company as the night's dispatch reads it, then synced: a retry the same night reuses what was dispatched.
  const night = async (attempts = 1) => {
    company.emptied_at = await emptiedAt();
    for (let attempt = 0; attempt < attempts; attempt++) assert.deepEqual(await ingestCompany(company), []);
  };

  before(async () => {
    await client.connect();
    company.id = (
      await client.query<{ id: string }>("insert into companies (name, job_board, company_board_id) values ($1, $2, $3) returning id", [
        company.name,
        company.job_board,
        company.company_board_id,
      ])
    ).rows[0]!.id;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(`https://boards-api.greenhouse.io/v1/boards/${company.company_board_id}/jobs`)) return Response.json({ jobs: listed });
      return realFetch(input, init);
    }) as typeof fetch;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await client.query("delete from companies where id = $1", [company.id]);
    await client.end();
  });

  it("keeps the jobs for a night, however often that night's sync is retried", async () => {
    listed = [posting];
    await night();
    assert.equal(await jobCount(), 1);
    // A new job is a change: the company is due again at the next night's dispatch.
    const { rows } = await client.query("select next_sync_at > now() + interval '11 hours' and next_sync_at < now() + interval '13 hours' as next_night from companies where id = $1", [company.id]);
    assert.equal(rows[0].next_night, true);
    listed = [];
    await night(2);
    assert.equal(await jobCount(), 1);
    assert.notEqual(await emptiedAt(), null);
  });

  it("forgets the empty night once the board lists jobs again", async () => {
    listed = [posting];
    await night();
    assert.equal(await emptiedAt(), null);
    listed = [];
    await night();
    assert.equal(await jobCount(), 1);
  });

  it("deletes the jobs when the next night's listing is empty too", async () => {
    await night();
    assert.equal(await jobCount(), 0);
  });
});
