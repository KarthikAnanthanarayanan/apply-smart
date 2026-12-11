import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { embedJobContents, embedJobSummaries, embedNew, embedTitles, SUMMARY_DIMENSIONS } from "../embeddings.js";

describe("normaliseTitle", () => {
  it("trims spaces, collapses each run of whitespace to one space and lower-cases", () => {
    assert.equal(normaliseTitle("  Senior\t\tData   Analyst  "), "senior data analyst");
    assert.equal(normaliseTitle("Data Analyst"), normaliseTitle("data  analyst "));
    assert.equal(normaliseTitle("Lead Nurse"), "lead nurse");
    assert.equal(normaliseTitle("Lead Nurse"), "lead nurse"); // a no-break space is \s to Supabase's Postgres (ICU)
    assert.equal(normaliseTitle("Lead﻿Nurse"), "lead﻿nurse"); // a zero-width no-break space isn't
  });

  it("trims spaces only, as the database's trim does: other whitespace at either end becomes one space", () => {
    assert.equal(normaliseTitle("\tChef\n"), " chef ");
  });
});

const { DATABASE_URL } = process.env;

describe("embedding", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const realFetch = globalThis.fetch;
  // A 768-dimension embedding whose kth component is k, so what's kept of it shows.
  const kept = `[${Array.from({ length: SUMMARY_DIMENSIONS }, (_, k) => k).join(",")}]`;
  let companyId: string;
  let asked: string[][];

  // Gemini, answering each embedContent request with one embedding per text, and remembering the texts. The database
  // is still asked through fetch.
  function geminiEmbeds() {
    asked = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).includes(":batchEmbedContents")) return realFetch(input, init);
      const texts = (JSON.parse(String(init!.body)).requests as { content: { parts: { text: string }[] } }[]).map(
        (request) => request.content.parts[0]!.text,
      );
      asked.push(texts);
      return Response.json({ embeddings: texts.map(() => ({ values: Array.from({ length: 768 }, (_, k) => k) })) });
    }) as typeof fetch;
  }

  async function addJobs(jobs: { title: string; raw_data: Record<string, unknown> }[]): Promise<string[]> {
    const ids: string[] = [];
    for (const [n, job] of jobs.entries()) {
      const { rows } = await client.query<{ id: string }>(
        `insert into jobs (company_id, company_name, board_job_id, duplicate_key, title, apply_url, raw_data)
         values ($1, 'Acme', $2, $2, $3, 'https://example.com', $4) returning id`,
        [companyId, `${run}-${randomUUID()}-${n}`, job.title, job.raw_data],
      );
      ids.push(rows[0]!.id);
    }
    return ids;
  }

  before(async () => {
    await client.connect();
    const { rows } = await client.query<{ id: string }>(
      `insert into companies (name, job_board, company_board_id) values ('Acme', 'greenhouse', $1) returning id`,
      [`test-embeddings-${run}`],
    );
    companyId = rows[0]!.id;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  after(async () => {
    await client.query("delete from companies where id = $1", [companyId]);
    await client.query("delete from role_summaries where summary like $1", [`%${run}%`]);
    await client.query("delete from title_embeddings where title like $1", [`%${run}%`]);
    await client.end();
  });

  it("embeds each content key once, as a document, giving it to every job with that key, a page of keys at a time", async () => {
    const [a, b, c] = [`a-${run}`, `b-${run}`, `c-${run}`];
    const ids = await addJobs([
      { title: "Chef", raw_data: { content_key: a, ad: "Cook the menu." } },
      { title: "Chef", raw_data: { content_key: a, ad: "Cook the menu." } },
      { title: "Nurse", raw_data: { content_key: b, ad: "Care for patients." } },
      { title: "Empty", raw_data: { content_key: c } },
    ]);
    geminiEmbeds();
    assert.equal((await embedJobContents([])).missing, 0);
    const result = await embedJobContents([a, b, b, c], { page: 1 });
    assert.deepEqual(asked, [["title: Chef | text: Cook the menu."], ["title: Nurse | text: Care for patients."]]);
    assert.deepEqual({ embedded: result.embedded, missing: result.missing, jobs: result.jobs }, { embedded: 2, missing: 3, jobs: 3 });
    const { rows } = await client.query("select id from jobs where id = any($1) and content_embedding is not null", [ids]);
    assert.equal(rows.length, 3);
  });

  it("embeds each job summary once, for similarity, keeping its first dimensions, giving it to every job with it", async () => {
    const [chef, nurse] = [`Role: chef ${run}.`, `Role: nurse ${run}.`];
    const ids = await addJobs([
      { title: "Chef", raw_data: { summary: chef } },
      { title: "Chef", raw_data: { summary: chef } },
      { title: "Nurse", raw_data: { summary: nurse } },
    ]);
    geminiEmbeds();
    assert.equal((await embedJobSummaries([])).missing, 0);
    const result = await embedJobSummaries([chef, nurse, nurse], { page: 1 });
    assert.deepEqual(asked, [[`task: sentence similarity | query: ${chef}`], [`task: sentence similarity | query: ${nurse}`]]);
    assert.deepEqual({ embedded: result.embedded, missing: result.missing, jobs: result.jobs }, { embedded: 2, missing: 2, jobs: 3 });
    const { rows } = await client.query<{ e: string }>("select summary_embedding::text as e from jobs where id = any($1)", [ids]);
    assert.deepEqual(
      rows.map((row) => row.e),
      [kept, kept, kept],
    );
  });

  it("embeds the role summaries role_summaries doesn't have, once each, in one request, and makes none when it has them all", async () => {
    const [chef, nurse, midwife] = [`Role: chef ${run}.`, `Role: nurse ${run}.`, `Role: midwife ${run}.`];
    await client.query("insert into role_summaries (summary, embedding) values ($1, $2)", [chef, `[${Array(SUMMARY_DIMENSIONS).fill(1)}]`]);
    geminiEmbeds();
    const result = await embedNew([nurse, chef, nurse, midwife], "role_summaries", "summary", "role summaries", null, false);
    assert.deepEqual(asked, [[`task: sentence similarity | query: ${nurse}`, `task: sentence similarity | query: ${midwife}`]]);
    assert.equal(result.embedded, 2);
    assert.deepEqual([...result.stored].sort(), [chef, midwife, nurse].sort());
    const { rows } = await client.query<{ e: string }>("select embedding::text as e from role_summaries where summary = $1", [nurse]);
    assert.equal(rows[0]!.e, kept);
    await embedNew([chef], "role_summaries", "summary", "role summaries", null, false);
    await embedNew([], "role_summaries", "summary", "role summaries", null, false);
    assert.equal(asked.length, 1);
  });

  it("embeds the titles given that title_embeddings doesn't have", async () => {
    geminiEmbeds();
    const given = await embedTitles([`nurse ${run}`, `nurse ${run}`]);
    assert.deepEqual([...given.stored], [`nurse ${run}`]);
    await embedTitles([`nurse ${run}`]);
    assert.deepEqual(asked, [[`task: sentence similarity | query: nurse ${run}`]]);
  });

  // Runs last: the client remembers a used-up quota for the rest of the day.
  it("stops when Gemini's daily quota runs out, leaving the rest for the next run, and says which summaries are stored", async () => {
    const [a, b] = [`qa-${run}`, `qb-${run}`];
    const ids = await addJobs([
      { title: "Chef", raw_data: { content_key: a, ad: "Cook." } },
      { title: "Nurse", raw_data: { content_key: b, ad: "Care." } },
    ]);
    const quota = JSON.stringify({ error: { code: 429, details: [{ violations: [{ quotaId: "EmbedContentRequestsPerDay" }] }] } });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input).includes(":batchEmbedContents") ? new Response(quota, { status: 429 }) : realFetch(input, init)) as typeof fetch;
    const warn = console.warn;
    console.warn = () => {};
    try {
      const result = await embedJobContents([a, b], { page: 1 });
      assert.equal(result.quotaReached, true);
      assert.equal(result.missing, 1);
    } finally {
      console.warn = warn;
    }
    const { rows } = await client.query("select id from jobs where id = any($1) and content_embedding is not null", [ids]);
    assert.equal(rows.length, 0);
    const chef = `Role: chef ${run}.`; // stored by the role summaries test
    const roles = await embedNew([chef, `Role: baker ${run}.`], "role_summaries", "summary", "role summaries", null, false);
    assert.equal(roles.quotaReached, true);
    assert.deepEqual([...roles.stored], [chef]);
  });
});
