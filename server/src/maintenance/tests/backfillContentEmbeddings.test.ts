import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanCompany, embeddingPlan, type StoredJob } from "../backfillContentEmbeddings.js";
import { storedRaw, withReadFacts } from "../../jobs/ingest/jobContent.js";

const PITCH = "We are a family business that has delivered for local shops for thirty years, and we are growing fast.";
// A driver's ad, its lines numbered so each job's differs, with the pitch every one of the company's ads has.
const ad = (n: number) => ({
  descriptionPlain: [
    "What you'll do",
    `Run ${n}: deliver parcels across the inner west, loading the van each morning and keeping the delivery log up to date.`,
    `Run ${n}: collect returns from local shops in the afternoon and bring them back to the depot before it closes.`,
    "What you'll need",
    `Run ${n}: you must hold a current driver licence and be comfortable lifting parcels of up to 20 kg all day.`,
    PITCH,
  ].join("\n"),
});

function stored(id: string, raw: unknown, over: Partial<StoredJob> = {}): StoredJob {
  return { id, title: "Delivery Driver", company_name: "Acme Couriers", raw_data: raw, hash: `h${id}`, embedded: false, ...over };
}

describe("cleanCompany", () => {
  it("cleans each job without a cleaned ad as ingest saves it, leaving out the paragraphs the company repeats", () => {
    const rows = [stored("1", ad(1)), stored("2", ad(2)), stored("3", ad(3))];
    const cleaned = cleanCompany(rows, "Acme Couriers", false);
    assert.equal(cleaned.updates.length, 3);
    const first = cleaned.updates[0]!;
    assert.equal(first.hash, "h1");
    assert.doesNotMatch(first.raw.ad as string, /family business/);
    assert.match(first.raw.ad as string, /Run 1/);
    assert.deepEqual(Object.keys(first.raw).sort(), [
      "ad",
      "content_key",
      "descriptionPlain",
      "facts",
      "summary",
      "title_field",
      "title_words",
    ]);
    assert.equal(cleaned.contents.size, 3);
  });

  it("keeps a paragraph only two of the company's ads have", () => {
    const cleaned = cleanCompany([stored("1", ad(1)), stored("2", ad(2))], "Acme Couriers", false);
    assert.match(cleaned.updates[0]!.raw.ad as string, /family business/);
  });

  it("skips a job already cleaned unless every job is asked for, and saves none whose data doesn't change", () => {
    const done = storedRaw(withReadFacts("Delivery Driver", ad(1)));
    const rows = [stored("1", done, { embedded: true }), stored("2", ad(2))];
    assert.deepEqual(
      cleanCompany(rows, "Acme Couriers", false).updates.map((update) => update.id),
      ["2"],
    );
    const all = cleanCompany(rows, "Acme Couriers", true);
    assert.deepEqual(
      all.updates.map((update) => update.id),
      ["2"],
    );
    assert.equal(all.contents.size, 1, "the cleaned job keeps its key and its embedding");
  });

  it("counts a job cleaned to no ad, which has no content to embed", () => {
    const cleaned = cleanCompany([stored("1", { descriptionPlain: "Drivers wanted." })], "Acme Couriers", false);
    assert.equal(cleaned.noAd, 1);
    assert.equal(cleaned.updates[0]!.raw.ad, null);
    assert.equal(cleaned.contents.size, 0);
  });

  it("finds an employer's repeated paragraphs among its own ads only", () => {
    const rows = [stored("1", ad(1)), stored("2", ad(2), { company_name: "Other Co" }), stored("3", ad(3), { company_name: "Other Co" })];
    const cleaned = cleanCompany(rows, "Acme Couriers", false);
    assert.ok(cleaned.updates.every((update) => /family business/.test(update.raw.ad as string)));
  });

  it("skips a job whose board data isn't an object", () => {
    assert.deepEqual(cleanCompany([stored("1", null)], "Acme Couriers", true).updates, []);
  });
});

describe("embeddingPlan", () => {
  it("counts the batched requests, the minutes at the per-minute limit and the price", () => {
    const plan = embeddingPlan(Array<number>(250).fill(2_000), 1_000, 100);
    assert.deepEqual(plan, { contents: 250, requests: 3, minutes: 1, tokens: 125_000, dollars: 0.025 });
    assert.deepEqual(embeddingPlan([], 1_000, 100), { contents: 0, requests: 0, minutes: 0, tokens: 0, dollars: 0 });
  });
});
