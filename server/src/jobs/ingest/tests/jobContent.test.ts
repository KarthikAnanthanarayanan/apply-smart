import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { paragraphKey } from "../adSections.js";
import { changesOnRereading, contentKey, contentText, readFromTitleAndAd, storedRaw, withReadFacts } from "../jobContent.js";

// An ad long enough to keep: its duties and requirements, then the company's pitch.
const DRIVER_AD = [
  "What you'll do",
  "Deliver parcels across the inner west on a set run, loading the van each morning and keeping the delivery log up to date.",
  "What you'll need",
  "You must hold a current driver licence and be comfortable lifting parcels of up to 20 kg throughout the day.",
  "Experience with a handheld scanner, or a willingness to learn one in your first week, is a plus.",
  "About us",
  "We are a family business that has delivered for local shops for thirty years.",
].join("\n");

describe("contentText", () => {
  it("is the job's title with its cleaned ad, as a document", () => {
    assert.equal(contentText("Chef", { ad: "Cook the menu." }), "title: Chef | text: Cook the menu.");
  });

  it("is null for a job with no ad", () => {
    assert.equal(contentText("Chef", { ad: null }), null);
    assert.equal(contentText("Chef", { descriptionPlain: "Cook the menu." }), null, "an ad not yet cleaned");
    assert.equal(contentText("Chef", null), null);
  });
});

describe("withReadFacts", () => {
  it("adds the ad's facts, its cleaned ad and the key of its content, which jobs with the same content share", () => {
    const raw = { descriptionPlain: DRIVER_AD };
    const read = withReadFacts("Delivery Driver", raw);
    assert.deepEqual((read.facts as { credentials?: string[] }).credentials, ["driver_licence"]);
    assert.equal(typeof read.ad, "string");
    assert.doesNotMatch(read.ad as string, /family business/);
    assert.equal(read.content_key, contentKey(contentText("Delivery Driver", read)!));
    assert.equal(withReadFacts("Delivery Driver", { ...raw }).content_key, read.content_key);
    assert.notEqual(withReadFacts("Courier", raw).content_key, read.content_key);
  });

  it("leaves out the paragraphs its company repeats in other ads", () => {
    const repeated = new Set([paragraphKey("We are a family business that has delivered for local shops for thirty years.")]);
    const raw = { descriptionPlain: DRIVER_AD.replace("About us\n", "") };
    assert.match(withReadFacts("Delivery Driver", raw).ad as string, /family business/);
    assert.doesNotMatch(withReadFacts("Delivery Driver", raw, { repeated }).ad as string, /family business/);
  });

  it("saves a job with too little ad as having none: a null ad and no key, its facts still read", () => {
    const read = withReadFacts("Delivery Driver", { descriptionPlain: "You must hold a current driver licence." });
    assert.equal(read.ad, null);
    assert.equal(read.content_key, undefined);
    assert.deepEqual((read.facts as { credentials?: string[] }).credentials, ["driver_licence"]);
  });

  it("reads again what a job saved before had, and leaves no key on a job with no content", () => {
    const saved = withReadFacts("Delivery Driver", { descriptionPlain: DRIVER_AD });
    const edited = withReadFacts("Delivery Driver", { ...saved, descriptionPlain: "" });
    assert.equal(edited.content_key, undefined);
    assert.equal(edited.ad, null);
    assert.deepEqual(edited.facts, withReadFacts("Delivery Driver", {}).facts);
    assert.equal(edited.descriptionPlain, "");
  });

  it("adds its title's words and field and its summary, which the match model reads", () => {
    const read = withReadFacts("Graduate Delivery Driver - Sydney", { descriptionPlain: DRIVER_AD });
    assert.deepEqual(read.title_words, ["delivery", "driver"]);
    assert.equal(read.title_field, "trades");
    // A graduate job: its summary names the role without the program around it (stageRoleTitle).
    assert.equal(read.summary, "Role: delivery driver. Field: trades. Level: entry. Must-haves: driver licence.");
  });

  it("reads the title signals again rather than keeping a saved job's", () => {
    const saved = { descriptionPlain: DRIVER_AD, title_words: ["old"], title_field: "health", summary: "old" };
    const read = withReadFacts("Courier", saved);
    assert.deepEqual(read.title_words, ["courier"]);
    assert.equal(read.title_field, "other");
    assert.match(read.summary as string, /^Role: courier\./);
  });
});

describe("storedRaw", () => {
  it("keeps the ad's text and what was read from it, and nothing else", () => {
    const raw = {
      descriptionPlain: "Drive",
      lists: [],
      facts: {},
      ad: "Drive",
      content_key: "k",
      title_words: ["drive"],
      title_field: "trades",
      summary: "Role: drive.",
      source: "prosple",
      location: "Sydney",
      id: 7,
    };
    assert.deepEqual(storedRaw(raw), {
      descriptionPlain: "Drive",
      lists: [],
      facts: {},
      ad: "Drive",
      content_key: "k",
      title_words: ["drive"],
      title_field: "trades",
      summary: "Role: drive.",
    });
  });

  it("reads the same text and facts from what's kept as from the board's whole job, on every board", () => {
    const fixtures = JSON.parse(readFileSync(new URL("../../tests/fixtures/metadata.json", import.meta.url), "utf8")) as {
      board: string;
      title: string;
      raw: Record<string, unknown>;
    }[];
    for (const { board, title, raw } of fixtures) {
      const raw2 = { ...raw, description: raw.description ?? `<p>${title}: you must hold a current driver licence.</p>` };
      assert.deepEqual(storedRaw(withReadFacts(title, raw2)), withReadFacts(title, storedRaw(raw2)), board);
    }
  });
});

describe("changesOnRereading", () => {
  const job = (title: string, raw: Record<string, unknown>) => ({ id: "j", title, employment_type: null, raw_data: raw });

  it("gives nothing for a job the current rules read the same, and only what changed otherwise", () => {
    const raw = { description: "Join our team." };
    const read = readFromTitleAndAd("Intermediate Accountant", raw, null);
    assert.equal(changesOnRereading(job("Intermediate Accountant", { ...raw, ...read, ad: "kept" })), null);
    const stale = { ...raw, ...read, facts: {}, ad: "kept" };
    assert.deepEqual(changesOnRereading(job("Intermediate Accountant", stale)), { facts: read.facts });
    assert.deepEqual(read.facts, { level: "mid" });
  });
});
