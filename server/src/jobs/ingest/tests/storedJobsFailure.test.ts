import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";
import { ingestCompany, type Company } from "../ingestJobs.js";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

describe("a sync that can't read the company's stored jobs", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const company: Company = { id: "", name: `Stored Jobs Test ${run}`, job_board: "greenhouse", company_board_id: `test-stored-${run}` };
  const realFetch = globalThis.fetch;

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
      if (url.startsWith("https://boards-api.greenhouse.io/")) {
        return Response.json({
          jobs: [
            {
              id: 1,
              title: "Nurse",
              company_name: "Stored Jobs Test",
              location: { name: "Sydney, NSW" },
              updated_at: new Date().toISOString(),
            },
          ],
        });
      }
      if (url.includes("/rest/v1/jobs?") && url.includes("select=board_job_id") && (init?.method ?? "GET") === "GET") {
        return Response.json({ message: "canceling statement due to statement timeout" }, { status: 500 });
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await client.query("delete from companies where id = $1", [company.id]);
    await client.end();
  });

  it("stops with an error for pg-boss to retry, instead of saving every job as if none were stored", async () => {
    const errors = await ingestCompany(company);
    assert.match(errors.join("\n"), /Could not load stored jobs/);
    const { rows } = await client.query("select id from jobs where company_id = $1", [company.id]);
    assert.equal(rows.length, 0);
  });

  it("counts a last attempt that couldn't read them as a failed night, so a company stuck this way is still cleansed", async () => {
    const failures = async () =>
      (await client.query<{ fetch_failures: number }>("select fetch_failures from companies where id = $1", [company.id])).rows[0]!
        .fetch_failures;
    const before = await failures();
    await ingestCompany(company, false);
    assert.equal(await failures(), before);
    await ingestCompany(company, true);
    assert.equal(await failures(), before + 1);
  });
});
