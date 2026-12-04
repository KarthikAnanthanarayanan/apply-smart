import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import {
  embedJobContents,
  embedJobSummaries,
  embedJobTitles,
  embedProfile,
  embedRoleSummaries,
  embedTitles,
  jobContentEmbeddingDeps,
  jobSummaryEmbeddingDeps,
  jobTitleEmbeddingDeps,
  roleSummaryEmbeddingDeps,
  SUMMARY_DIMENSIONS,
  titleEmbeddingDeps,
} from "../embeddings.js";
import { GeminiDailyQuotaError } from "../../llm/client/errors.js";
import { embedNewContents, embedNewSummaries, embedNewTitles } from "../../../jobs/ingest/ingestJobs.js";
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
    assert.deepEqual(asked, [["task: sentence similarity | query: data analyst"]]);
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
    assert.deepEqual(asked[0], ["task: sentence similarity | query: graduate nurse", "task: sentence similarity | query: clinical nurse"]);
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
    assert.deepEqual(asked, [["task: sentence similarity | query: chef"]]);
    assert.equal(result.jobs, 2);
    assert.equal(jobs[3]!.embedding, undefined);
    const all = await embedJobTitles(null, deps);
    assert.deepEqual(asked[1], ["task: sentence similarity | query: baker"]);
    assert.equal(all.missing, 1);
  });

  it("embeds a job's title without its stage and seniority words, so it's compared with roles at any level", async () => {
    const { jobs, asked, deps } = fakeJobs([{ title: "Graduate Software Engineer" }, { title: "Senior Chef (Sydney)" }]);
    await embedJobTitles(null, deps);
    assert.deepEqual(asked, [["task: sentence similarity | query: software engineer", "task: sentence similarity | query: chef (sydney)"]]);
    assert.ok(jobs.every((job) => job.embedding));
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

// Jobs with content keys in memory, unembedded_job_contents and save_job_content_embeddings as the SQL does them.
function fakeContents(
  jobs: { key: string; title: string; text?: string; embedding?: string }[],
  embed?: (texts: string[]) => Promise<number[][]>,
) {
  const asked: string[][] = [];
  const deps: typeof jobContentEmbeddingDeps = {
    loadUnembeddedJobContents: async (keys, after, limit) => {
      const keyed = new Map<string, { content_key: string; title: string; raw_data: unknown }>();
      for (const job of jobs)
        if (!job.embedding && (keys === null || keys.includes(job.key)) && (after === null || job.key > after) && !keyed.has(job.key))
          keyed.set(job.key, {
            content_key: job.key,
            title: job.title,
            raw_data: job.text === undefined ? { ad: null } : { ad: job.text },
          });
      return [...keyed.values()].sort((a, b) => (a.content_key < b.content_key ? -1 : 1)).slice(0, limit);
    },
    saveJobContentEmbeddings: async (rows) => {
      let saved = 0;
      for (const row of rows)
        for (const job of jobs)
          if (job.key === row.key && !job.embedding) {
            job.embedding = row.embedding;
            saved++;
          }
      return saved;
    },
    embed:
      embed ??
      (async (texts) => {
        asked.push(texts);
        return texts.map(() => [0.5]);
      }),
  };
  return { jobs, asked, deps };
}

describe("embedJobContents", () => {
  it("embeds each content key once, as a document, giving it to every job with that key, a page of keys at a time", async () => {
    const { jobs, asked, deps } = fakeContents([
      { key: "a", title: "Chef", text: "Cook the menu." },
      { key: "a", title: "Chef", text: "Cook the menu." },
      { key: "b", title: "Nurse", text: "Care for patients." },
      { key: "c", title: "Baker", text: "Bake bread.", embedding: "[1]" },
    ]);
    const result = await embedJobContents(null, deps, { page: 1 });
    assert.deepEqual(asked, [["title: Chef | text: Cook the menu."], ["title: Nurse | text: Care for patients."]]);
    assert.deepEqual({ embedded: result.embedded, missing: result.missing, jobs: result.jobs }, { embedded: 2, missing: 2, jobs: 3 });
    assert.ok(jobs.every((job) => job.embedding));
  });

  it("embeds only the keys asked for, and makes no call for none or for a job with no text", async () => {
    const { asked, deps } = fakeContents([
      { key: "a", title: "Chef", text: "Cook the menu." },
      { key: "b", title: "Nurse", text: "Care for patients." },
      { key: "e", title: "Empty" },
    ]);
    assert.equal((await embedJobContents([], deps)).missing, 0);
    await embedJobContents(["b", "b", "e"], deps);
    assert.deepEqual(asked, [["title: Nurse | text: Care for patients."]]);
  });

  it("stops when Gemini's daily quota runs out, leaving the rest for the next run", async () => {
    const { jobs, deps } = fakeContents(
      [
        { key: "a", title: "Chef", text: "Cook." },
        { key: "b", title: "Nurse", text: "Care." },
      ],
      async () => {
        throw new GeminiDailyQuotaError("embedding", Date.now() + 60_000);
      },
    );
    const result = await embedJobContents(null, deps, { page: 1 });
    assert.equal(result.quotaReached, true);
    assert.equal(result.missing, 1);
    assert.ok(jobs.every((job) => !job.embedding));
  });
});

describe("embedNewContents", () => {
  it("embeds the saved jobs' content keys, and a failure doesn't fail the company's sync", async () => {
    const seen: string[][] = [];
    await embedNewContents("lever/acme", [{ raw_data: { content_key: "a" } }, { raw_data: {} }], async (keys) => {
      seen.push(keys);
      throw new Error("Gemini is down");
    });
    assert.deepEqual(seen, [["a"]]);
  });

  it("makes no call when no saved job has content", async () => {
    let called = false;
    await embedNewContents("lever/acme", [{ raw_data: {} }], async () => {
      called = true;
      return { errors: [] };
    });
    assert.equal(called, false);
  });
});

// A 768-dimension embedding whose kth component is k, so what's kept of it shows.
const fullEmbedding = () => Array.from({ length: 768 }, (_, k) => k);
const kept = `[${Array.from({ length: SUMMARY_DIMENSIONS }, (_, k) => k).join(",")}]`;

// Jobs with summaries in memory, unembedded_job_summaries and save_job_summary_embeddings as the SQL does them.
function fakeSummaries(jobs: { summary: string; embedding?: string }[], embed?: (texts: string[]) => Promise<number[][]>) {
  const asked: string[][] = [];
  const deps: typeof jobSummaryEmbeddingDeps = {
    loadUnembeddedJobSummaries: async (summaries, after, limit) =>
      [...new Set(jobs.filter((job) => !job.embedding).map((job) => job.summary))]
        .filter((summary) => (summaries === null || summaries.includes(summary)) && (after === null || summary > after))
        .sort()
        .slice(0, limit),
    saveJobSummaryEmbeddings: async (rows) => {
      let saved = 0;
      for (const row of rows)
        for (const job of jobs)
          if (job.summary === row.summary && !job.embedding) {
            job.embedding = row.embedding;
            saved++;
          }
      return saved;
    },
    embed:
      embed ??
      (async (texts) => {
        asked.push(texts);
        return texts.map(fullEmbedding);
      }),
  };
  return { jobs, asked, deps };
}

describe("embedJobSummaries", () => {
  it("embeds each summary once, for similarity, keeping its first dimensions, giving it to every job with it", async () => {
    const { jobs, asked, deps } = fakeSummaries([
      { summary: "Role: chef." },
      { summary: "Role: chef." },
      { summary: "Role: nurse." },
      { summary: "Role: baker.", embedding: "[1]" },
    ]);
    const result = await embedJobSummaries(null, deps, { page: 1 });
    assert.deepEqual(asked, [["task: sentence similarity | query: Role: chef."], ["task: sentence similarity | query: Role: nurse."]]);
    assert.deepEqual({ embedded: result.embedded, missing: result.missing, jobs: result.jobs }, { embedded: 2, missing: 2, jobs: 3 });
    assert.deepEqual(
      jobs.map((job) => job.embedding),
      [kept, kept, kept, "[1]"],
    );
  });

  it("embeds only the summaries asked for, and makes no call for none", async () => {
    const { asked, deps } = fakeSummaries([{ summary: "Role: chef." }, { summary: "Role: nurse." }]);
    assert.equal((await embedJobSummaries([], deps)).missing, 0);
    await embedJobSummaries(["Role: nurse.", "Role: nurse."], deps);
    assert.deepEqual(asked, [["task: sentence similarity | query: Role: nurse."]]);
  });

  it("stops when Gemini's daily quota runs out, leaving the rest for the next run", async () => {
    const { jobs, deps } = fakeSummaries([{ summary: "a" }, { summary: "b" }], async () => {
      throw new GeminiDailyQuotaError("embedding", Date.now() + 60_000);
    });
    const result = await embedJobSummaries(null, deps, { page: 1 });
    assert.equal(result.quotaReached, true);
    assert.ok(jobs.every((job) => !job.embedding));
  });
});

describe("embedRoleSummaries", () => {
  function fakeRoles(known: string[] = []) {
    const store = new Map(known.map((summary) => [summary, "[1]"]));
    const asked: string[][] = [];
    const deps: typeof roleSummaryEmbeddingDeps = {
      loadRoleSummaries: async (summaries) => new Set(summaries.filter((summary) => store.has(summary))),
      saveRoleSummaries: async (rows) => {
        for (const row of rows) store.set(row.summary, row.embedding);
      },
      embed: async (texts) => {
        asked.push(texts);
        return texts.map(fullEmbedding);
      },
    };
    return { store, asked, deps };
  }

  it("embeds the summaries role_summaries doesn't have, once each, as job summaries are, in one request", async () => {
    const { store, asked, deps } = fakeRoles(["Role: chef."]);
    const result = await embedRoleSummaries(["Role: nurse.", "Role: chef.", "Role: nurse.", "Role: midwife."], deps);
    assert.deepEqual(asked, [["task: sentence similarity | query: Role: nurse.", "task: sentence similarity | query: Role: midwife."]]);
    assert.equal(result.embedded, 2);
    assert.equal(store.get("Role: nurse."), kept);
    assert.equal(store.get("Role: chef."), "[1]", "a known summary keeps its embedding");
  });

  it("makes no call when every summary is known, nor for none", async () => {
    const { asked, deps } = fakeRoles(["Role: chef."]);
    await embedRoleSummaries(["Role: chef."], deps);
    await embedRoleSummaries([], deps);
    assert.deepEqual(asked, []);
  });
});

describe("embedNewSummaries", () => {
  it("embeds the saved jobs' summaries, and a failure doesn't fail the company's sync", async () => {
    const seen: string[][] = [];
    await embedNewSummaries("lever/acme", [{ raw_data: { summary: "Role: chef." } }, { raw_data: {} }], async (summaries) => {
      seen.push(summaries);
      throw new Error("Gemini is down");
    });
    assert.deepEqual(seen, [["Role: chef."]]);
  });

  it("makes no call when no saved job has a summary", async () => {
    let called = false;
    await embedNewSummaries("lever/acme", [{ raw_data: {} }], async () => {
      called = true;
      return { errors: [] };
    });
    assert.equal(called, false);
  });
});

describe("embedProfile", () => {
  it("embeds the profile's text as a query, as a vector", async () => {
    const asked: string[][] = [];
    const vector = await embedProfile("Level: entry", async (texts) => {
      asked.push(texts);
      return [[0.25, 0.5]];
    });
    assert.deepEqual(asked, [["task: search result | query: Level: entry"]]);
    assert.equal(vector, "[0.25,0.5]");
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
