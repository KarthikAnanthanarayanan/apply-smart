import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";
import { deleteJobsOfFailingCompaniesUpdatedBefore } from "../../../../database/queries/jobs.js";
import { BOARDS_WITHOUT_DATES } from "../../jobs/boards/index.js";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

describe("expiring the jobs of companies whose fetch failed", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const companies: Record<string, string> = {};

  before(async () => {
    await client.connect();
    for (const board of ["greenhouse", "bamboohr"]) {
      companies[board] = (
        await client.query<{ id: string }>(
          "insert into companies (name, job_board, company_board_id, fetch_failures) values ($1, $2, $3, 1) returning id",
          [`Expiry Test ${run}`, board, `test-expiry-${board}-${run}`],
        )
      ).rows[0]!.id;
      await client.query(
        "insert into jobs (company_id, board_job_id, duplicate_key, title, last_updated) values ($1, '1', $2, 'Nurse', '2000-01-01')",
        [companies[board], `test-expiry-${board}-${run}`],
      );
    }
  });

  after(async () => {
    await client.query("delete from companies where id = any($1)", [Object.values(companies)]);
    await client.end();
  });

  it("keeps the jobs of a board that gives no dates, which are dated when first stored, not when posted", async () => {
    await deleteJobsOfFailingCompaniesUpdatedBefore("2000-01-02T00:00:00Z", BOARDS_WITHOUT_DATES);
    const { rows } = await client.query<{ job_board: string }>(
      "select c.job_board from jobs j join companies c on c.id = j.company_id where c.id = any($1)",
      [Object.values(companies)],
    );
    assert.deepEqual(rows.map((row) => row.job_board), ["bamboohr"]);
  });
});
