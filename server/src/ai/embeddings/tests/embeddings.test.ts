import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { embedTitles, titleEmbeddingDeps } from "../embeddings.js";
import { embedNewTitles } from "../../../jobs/ingest/ingestJobs.js";
import { backfillPlan } from "../../../maintenance/backfillTitleEmbeddings.js";

// A titles cache in memory, and an embedding call that records what it was asked for.
function fakeCache(cached: string[] = []) {
  const store = new Map(cached.map((title) => [title, "[1]"]));
  const asked: string[][] = [];
  const deps: typeof titleEmbeddingDeps = {
    loadEmbeddedTitles: async (titles) => new Set(titles.filter((title) => store.has(title))),
    saveTitleEmbeddings: async (rows) => {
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
  it("lower-cases, trims and collapses whitespace", () => {
    assert.equal(normaliseTitle("  Senior\t\tData   Analyst \n"), "senior data analyst");
    assert.equal(normaliseTitle("Data Analyst"), normaliseTitle("data  analyst "));
  });

  it("leaves a non-breaking space alone, as normalise_title does", () => {
    assert.equal(normaliseTitle("A B"), "a b");
  });
});

describe("embedTitles", () => {
  it("embeds one title once whatever its case or spacing", async () => {
    const { store, asked, deps } = fakeCache();
    await embedTitles(["Data Analyst", "  data   ANALYST", "data analyst\t"], deps);
    assert.deepEqual(asked, [["task: search result | query: data analyst"]]);
    assert.deepEqual([...store.keys()], ["data analyst"]);
  });

  it("makes no embedding call for a title already cached", async () => {
    const { asked, deps } = fakeCache(["registered nurse"]);
    const result = await embedTitles(["Registered Nurse", " registered  nurse "], deps);
    assert.deepEqual(asked, []);
    assert.equal(result.embedded, 0);
  });

  it("embeds only the titles not cached, in one batched request", async () => {
    const { asked, deps } = fakeCache(["registered nurse"]);
    await embedTitles(["Registered Nurse", "Graduate Nurse", "Clinical Nurse"], deps);
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0], ["task: search result | query: graduate nurse", "task: search result | query: clinical nurse"]);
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
  it("counts what's cached, the batched requests and the days at the daily budget", () => {
    assert.deepEqual(backfillPlan(11_166, 1_700, 800, 80), { distinct: 11_166, cached: 9_466, toEmbed: 1_700, requests: 22, days: 3 });
    assert.deepEqual(backfillPlan(10, 0, 800, 80), { distinct: 10, cached: 10, toEmbed: 0, requests: 0, days: 0 });
  });
});
