import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { embedJobTitles, embedTitles, jobTitleEmbeddingDeps, titleEmbeddingDeps } from "../embeddings.js";
import { embedNewTitles } from "../../../jobs/ingest/ingestJobs.js";
import { backfillPlan } from "../../../maintenance/backfillTitleEmbeddings.js";

// custom_titles in memory, and an embedding call that records what it was asked for.
function fakeCache(cached: string[] = []) {
  const store = new Map(cached.map((title) => [title, "[1]"]));
  const asked: string[][] = [];
  const deps: typeof titleEmbeddingDeps = {
    loadCustomTitles: async (titles) => new Set(titles.filter((title) => store.has(title))),
    saveCustomTitles: async (rows) => {
      for (const row of rows) store.set(row.title, row.embedding);
    },
    embed: async (texts) => {
      asked.push(texts);
      return texts.map(() => [0.5]);
    },
  };
  return { store, asked, deps };
}

describe("normaliseTitle", () => {
  it("trims spaces, collapses each run of whitespace to one space and lower-cases", () => {
    assert.equal(normaliseTitle("  Senior\t\tData   Analyst  "), "senior data analyst");
    assert.equal(normaliseTitle("Data Analyst"), normaliseTitle("data  analyst "));
    assert.equal(normaliseTitle("Lead\u2003Nurse"), "lead nurse");
    assert.equal(normaliseTitle("Lead\u00a0Nurse"), "lead nurse"); // a no-break space is \s to Supabase's Postgres (ICU)
    assert.equal(normaliseTitle("Lead\ufeffNurse"), "lead\ufeffnurse"); // a zero-width no-break space isn't
  });

  it("trims spaces only, as the database's trim does: other whitespace at either end becomes one space", () => {
    assert.equal(normaliseTitle("\tChef\n"), " chef ");
  });
});

describe("embedTitles", () => {
  it("embeds one title once whatever its case or spacing", async () => {
    const { store, asked, deps } = fakeCache();
    await embedTitles(["Data Analyst", "  data   ANALYST", "data\tanalyst "], deps);
    assert.deepEqual(asked, [["task: search result | query: data analyst"]]);
    assert.deepEqual([...store.keys()], ["data analyst"]);
  });

  it("makes no embedding call for a title custom_titles has", async () => {
    const { asked, deps } = fakeCache(["registered nurse"]);
    const result = await embedTitles(["Registered Nurse", " registered  nurse "], deps);
    assert.deepEqual(asked, []);
    assert.equal(result.embedded, 0);
  });

  it("embeds only the titles custom_titles doesn't have, in one batched request", async () => {
    const { asked, deps } = fakeCache(["registered nurse"]);
    await embedTitles(["Registered Nurse", "Graduate Nurse", "Clinical Nurse"], deps);
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0], ["task: search result | query: graduate nurse", "task: search result | query: clinical nurse"]);
  });
});

// Jobs in memory: each has a title and maybe an embedding, as the jobs table holds them.
function fakeJobs(jobs: { title: string; embedding?: string }[]) {
  const asked: string[][] = [];
  const deps: typeof jobTitleEmbeddingDeps = {
    loadUnembeddedJobTitles: async (titles) =>
      [...new Set(jobs.filter((job) => !job.embedding).map((job) => normaliseTitle(job.title)))].filter(
        (title) => !titles || titles.includes(title),
      ),
    saveJobTitleEmbeddings: async (rows) => {
      let saved = 0;
      for (const row of rows)
        for (const job of jobs)
          if (!job.embedding && normaliseTitle(job.title) === row.title) {
            job.embedding = row.embedding;
            saved++;
          }
      return saved;
    },
    embed: async (texts) => {
      asked.push(texts);
      return texts.map(() => [0.5]);
    },
  };
  return { jobs, asked, deps };
}

describe("embedJobTitles", () => {
  it("makes no embedding call for a new job whose title another job has: it took that job's as it was saved", async () => {
    // As the jobs_title_embedding trigger leaves them: the new posting already has the earlier one's embedding.
    const { asked, deps } = fakeJobs([
      { title: "Registered Nurse", embedding: "[1]" },
      { title: "registered  nurse", embedding: "[1]" },
    ]);
    const result = await embedJobTitles(["registered  nurse"], deps);
    assert.deepEqual(asked, []);
    assert.equal(result.embedded, 0);
  });

  it("embeds a title no job has once, and gives it to every job with that title", async () => {
    const { jobs, asked, deps } = fakeJobs([
      { title: "Chef" },
      { title: " chef" },
      { title: "Nurse", embedding: "[1]" },
      { title: "Baker" },
    ]);
    const result = await embedJobTitles(["Chef", " chef"], deps);
    assert.deepEqual(asked, [["task: search result | query: chef"]]);
    assert.equal(result.jobs, 2);
    assert.equal(jobs[3]!.embedding, undefined);
    const all = await embedJobTitles(null, deps);
    assert.deepEqual(asked[1], ["task: search result | query: baker"]);
    assert.equal(all.missing, 1);
  });

  it("makes no call for no titles", async () => {
    const { asked, deps } = fakeJobs([{ title: "Chef" }]);
    assert.equal((await embedJobTitles([], deps)).missing, 0);
    assert.deepEqual(asked, []);
  });
});

describe("embedNewTitles", () => {
  it("embeds the saved jobs' titles, and a failure doesn't fail the company's sync", async () => {
    const seen: string[][] = [];
    await embedNewTitles("lever/acme", [{ title: "Nurse" }, { title: "Chef" }], async (titles) => {
      seen.push(titles);
      throw new Error("Gemini is down");
    });
    assert.deepEqual(seen, [["Nurse", "Chef"]]);
  });

  it("makes no call when nothing was saved", async () => {
    let called = false;
    await embedNewTitles("lever/acme", [], async () => {
      called = true;
      return { embedded: 0, errors: [], quotaReached: false };
    });
    assert.equal(called, false);
  });
});

describe("backfillPlan", () => {
  it("counts the batched requests, the minutes at the per-minute limit and the price", () => {
    const plan = backfillPlan(
      Array.from({ length: 250 }, (_, i) => `title ${i}`),
      1_000,
      100,
    );
    assert.equal(plan.titles, 250);
    assert.equal(plan.batches, 3);
    assert.equal(plan.minutes, 1);
    assert.ok(plan.tokens > 0 && plan.dollars === (plan.tokens / 1_000_000) * 0.2);
    assert.deepEqual(backfillPlan([], 1_000, 100), { titles: 0, batches: 0, minutes: 0, tokens: 0, dollars: 0 });
  });
});
