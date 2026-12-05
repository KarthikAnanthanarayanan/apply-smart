import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import {
  embedJobContents,
  embedJobSummaries,
  embedProfile,
  embedRoleSummaries,
  jobContentEmbeddingDeps,
  jobSummaryEmbeddingDeps,
  roleSummaryEmbeddingDeps,
  SUMMARY_DIMENSIONS,
} from "../embeddings.js";
import { GeminiDailyQuotaError } from "../../llm/client/errors.js";
import { embedNewContents, embedNewSummaries } from "../../../jobs/ingest/ingestJobs.js";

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
    assert.deepEqual([...result.stored].sort(), ["Role: chef.", "Role: midwife.", "Role: nurse."]);
  });

  it("says which summaries are stored when embedding some failed", async () => {
    const { deps } = fakeRoles(["Role: chef."]);
    const result = await embedRoleSummaries(["Role: chef.", "Role: nurse."], {
      ...deps,
      embed: async () => {
        throw new Error("Gemini is down");
      },
    });
    assert.deepEqual([...result.stored], ["Role: chef."]);
    assert.equal(result.errors.length, 1);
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
