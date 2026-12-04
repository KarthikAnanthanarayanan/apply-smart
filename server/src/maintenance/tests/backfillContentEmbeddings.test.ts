import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { embeddingPlan, readBatch, type StoredJob } from "../backfillContentEmbeddings.js";
import { withReadFacts } from "../../jobs/ingest/jobContent.js";

const AD = { descriptionPlain: "You must hold a current driver licence." };

function stored(overrides: Partial<StoredJob> = {}): StoredJob {
  return { id: "1", title: "Delivery Driver", raw_data: AD, has_facts: false, embedded: false, ...overrides };
}

describe("readBatch", () => {
  it("reads the facts and content key of each job without facts, as ingest saves them", () => {
    const { facts, content_key } = withReadFacts("Delivery Driver", AD);
    const batch = readBatch([stored(), stored({ id: "2", has_facts: true, raw_data: withReadFacts("Delivery Driver", AD) })]);
    assert.deepEqual(batch.updates, [{ id: "1", read: { facts, content_key } }]);
  });

  it("counts each content still to embed once, however many jobs share it, and the jobs with nothing to embed", () => {
    const batch = readBatch([
      stored(),
      stored({ id: "2" }),
      stored({ id: "3", title: "Courier" }),
      stored({ id: "4", raw_data: {} }),
      stored({ id: "5", embedded: true }),
      stored({ id: "6", raw_data: null }),
    ]);
    assert.equal(batch.contents.size, 2);
    assert.equal(batch.unembedded, 4);
    assert.equal(batch.noContent, 1);
    const { facts, content_key } = withReadFacts("Delivery Driver", AD);
    assert.deepEqual(batch.updates.at(-1), { id: "5", read: { facts, content_key } });
    assert.equal(batch.updates.length, 5, "a job whose board data isn't an object is skipped");
  });
});

describe("embeddingPlan", () => {
  it("counts the batched requests, the minutes at the per-minute limit and the price", () => {
    const plan = embeddingPlan(Array<number>(250).fill(2_000), 1_000, 100);
    assert.deepEqual(plan, { contents: 250, requests: 3, minutes: 1, tokens: 125_000, dollars: 0.025 });
    assert.deepEqual(embeddingPlan([], 1_000, 100), { contents: 0, requests: 0, minutes: 0, tokens: 0, dollars: 0 });
  });
});
