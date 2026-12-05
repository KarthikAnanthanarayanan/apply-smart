import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { CROSS_BOARD_COPIES_SQL, type DeletedCopy } from "../crossBoardCopies.js";

const { DATABASE_URL } = process.env;

// Runs the statement against temporary jobs and companies tables in a transaction that's rolled back.
describe("deleteCrossBoardCopies", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const q = (sql: string, params: unknown[] = []) => client.query(sql, params);

  async function company(name: string, board: string, boardId: string, intermediary = false): Promise<string> {
    const id = randomUUID();
    await q("insert into companies values ($1, $2, $3, $4, $5)", [id, name, board, boardId, intermediary]);
    return id;
  }
  async function job(companyId: string, title: string, city: string | null, state: string | null, companyName: string | null = null) {
    const id = randomUUID();
    await q("insert into jobs values ($1, $2, $3, $4, $5, $6)", [id, companyId, title, city, state, companyName]);
    return id;
  }
  const left = async () => (await q("select title, company_id from jobs order by title, company_id")).rows;
  const run = async () => (await q(CROSS_BOARD_COPIES_SQL)).rows as DeletedCopy[];

  before(async () => {
    await client.connect();
    await q("begin");
    await q(`create temporary table companies (id uuid primary key, name text, job_board text, company_board_id text,
             intermediary boolean) on commit drop`);
    await q(`create temporary table jobs (id uuid primary key, company_id uuid, title text, city text, state text,
             company_name text) on commit drop`);
  });
  after(async () => {
    await q("rollback");
    await client.end();
  });
  beforeEach(async () => {
    await q("truncate jobs, companies");
  });

  it("keeps the copy on the employer's careers site, not its feed for job sites", async () => {
    const careers = await company("St Vincent's Health Australia", "workday", "svha.wd3/SVHA_SVHA");
    const feed = await company("St Vincent's Health Australia", "workday", "svha.wd3/broadbean_external");
    await job(careers, "Registered Nurse", "Sydney", "New South Wales");
    await job(feed, "Registered  nurse", "Sydney", "New South Wales");
    await job(feed, "Enrolled Nurse", "Melbourne", "Victoria");
    const deleted = await run();
    assert.deepEqual(deleted, [
      {
        title: "Registered  nurse",
        employer: "st vincent's health australia",
        kept_board: "workday/svha.wd3/SVHA_SVHA",
        deleted_board: "workday/svha.wd3/broadbean_external",
      },
    ]);
    assert.deepEqual(
      (await left()).map((row) => [row.title, row.company_id === careers ? "careers" : "feed"]),
      [
        ["Enrolled Nurse", "feed"],
        ["Registered Nurse", "careers"],
      ],
    );
  });

  it("keeps the board listing the most of the employer's jobs when neither is a feed", async () => {
    const main = await company("Bluprintx", "teamtailor", "bluprintx");
    const old = await company("Bluprintx", "bamboohr", "bluprintx");
    await job(main, "Commercial Account Executive", "Sydney", "New South Wales");
    await job(main, "Marketing Manager", "Sydney", "New South Wales");
    await job(old, "Commercial Account Executive", "Sydney", "New South Wales");
    assert.equal((await run()).length, 1);
    assert.ok((await left()).every((row) => row.company_id === main));
  });

  it("keeps jobs in different places, of different employers, and one company's own repeats", async () => {
    const a = await company("Acme", "greenhouse", "acme");
    const b = await company("Acme", "lever", "acme");
    const c = await company("Other Co", "lever", "otherco");
    await job(a, "Engineer", "Sydney", "New South Wales");
    await job(b, "Engineer", "Perth", "Western Australia");
    await job(c, "Engineer", "Sydney", "New South Wales");
    await job(a, "Analyst", null, "Victoria");
    await job(a, "Analyst", null, "Victoria");
    assert.deepEqual(await run(), []);
    assert.equal((await left()).length, 5);
  });

  it("leaves Prosple's roles to its own rule", async () => {
    const prosple = await company("Prosple", "prosple", "prosple");
    const acme = await company("Acme Bank", "workday", "acme.wd3/careers");
    await job(prosple, "Technology Graduate Program", "Sydney", "New South Wales", "Acme Bank");
    await job(acme, "Technology Graduate Program", "Sydney", "New South Wales");
    assert.deepEqual(await run(), []);
  });

  it("keeps an employer's copy over an agency's that names the same employer", async () => {
    const agency = await company("Big Agency", "jobadder", "bigagency", true);
    const employer = await company("Acme", "lever", "acme");
    await job(agency, "Accountant", "Brisbane", "Queensland", "Acme");
    await job(agency, "Bookkeeper", "Brisbane", "Queensland", "Acme");
    await job(employer, "Accountant", "Brisbane", "Queensland");
    assert.equal((await run())[0]!.deleted_board, "jobadder/bigagency");
    assert.deepEqual(
      (await left()).map((row) => [row.title, row.company_id === employer]),
      [
        ["Accountant", true],
        ["Bookkeeper", false],
      ],
    );
  });
});
