import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { paragraphKey } from "../adSections.js";
import { documentText } from "../../../ai/embeddings/texts.js";
import { changesOnRereading, storedRaw } from "../jobContent.js";

// An ad long enough to keep: its duties and requirements, then the company's pitch.
const DRIVER_AD = [
  "What you'll do",
  "Deliver parcels across the inner west on a set run, loading the van each morning and keeping the delivery log up to date.",
  "What you'll need",
  "You must have 2+ years of experience driving a van and be comfortable lifting parcels of up to 20 kg throughout the day.",
  "Experience with a handheld scanner, or a willingness to learn one in your first week, is a plus.",
  "About us",
  "We are a family business that has delivered for local shops for thirty years.",
].join("\n");

describe("storedRaw", () => {
  it("adds the ad's facts, its cleaned ad and the key of its content, which jobs with the same content share", () => {
    const raw = { descriptionPlain: DRIVER_AD };
    const read = storedRaw("Delivery Driver", raw);
    assert.deepEqual(read.facts, { level: "mid" });
    assert.equal(typeof read.ad, "string");
    assert.doesNotMatch(read.ad as string, /family business/);
    assert.equal(
      read.content_key,
      createHash("sha256")
        .update(documentText("Delivery Driver", read.ad as string))
        .digest("hex"),
    );
    assert.equal(storedRaw("Delivery Driver", { ...raw }).content_key, read.content_key);
    assert.notEqual(storedRaw("Courier", raw).content_key, read.content_key);
  });

  it("leaves out the paragraphs its company repeats in other ads", () => {
    const repeated = new Set([paragraphKey("We are a family business that has delivered for local shops for thirty years.")]);
    const raw = { descriptionPlain: DRIVER_AD.replace("About us\n", "") };
    assert.match(storedRaw("Delivery Driver", raw).ad as string, /family business/);
    assert.doesNotMatch(storedRaw("Delivery Driver", raw, { repeated }).ad as string, /family business/);
  });

  it("saves a job with too little ad as having none: a null ad and no key, its facts still read", () => {
    const read = storedRaw("Delivery Driver", { descriptionPlain: "You must have 2+ years of experience driving." });
    assert.equal(read.ad, null);
    assert.equal(read.content_key, undefined);
    assert.deepEqual(read.facts, { level: "mid" });
  });

  it("reads again what a job saved before had, and leaves no key on a job with no content", () => {
    const saved = storedRaw("Delivery Driver", { descriptionPlain: DRIVER_AD });
    const edited = storedRaw("Delivery Driver", { ...saved, descriptionPlain: "" });
    assert.equal(edited.content_key, undefined);
    assert.equal(edited.ad, null);
    assert.deepEqual(edited.facts, storedRaw("Delivery Driver", {}).facts);
    assert.equal(edited.descriptionPlain, "");
  });

  it("adds its summary, which the match model reads", () => {
    const read = storedRaw("Graduate Delivery Driver - Sydney", { descriptionPlain: DRIVER_AD });
    // A graduate job: its summary names the role without the program around it (stageRoleTitle).
    assert.equal(read.summary, "Role: delivery driver. Field: trades. Level: entry.");
  });

  it("reads the summary and title again rather than keeping a saved job's", () => {
    const read = storedRaw("Courier", { descriptionPlain: DRIVER_AD, summary: "old", clean_title: "old" });
    assert.match(read.summary as string, /^Role: courier\./);
    assert.equal(read.clean_title, "courier");
  });

  it("adds the role its title names, which titleMatch reads", () => {
    assert.equal(storedRaw("Graduate Delivery Driver - Sydney", { descriptionPlain: DRIVER_AD }).clean_title, "delivery driver");
  });
});

describe("what storedRaw keeps", () => {
  it("keeps the ad's text and what was read from it, and nothing else", () => {
    const raw = {
      descriptionPlain: "Drive",
      lists: [],
      facts: {},
      ad: "Drive",
      content_key: "k",
      summary: "Role: drive.",
      clean_title: "drive",
      source: "prosple",
      location: "Sydney",
      id: 7,
    };
    assert.deepEqual(Object.keys(storedRaw("Drive", raw)).sort(), ["ad", "clean_title", "descriptionPlain", "facts", "lists", "summary"]);
  });

  it("reads the same text and facts from what's kept as from the board's whole job, on every board", () => {
    const fixtures = JSON.parse(readFileSync(new URL("../../tests/fixtures/metadata.json", import.meta.url), "utf8")) as {
      board: string;
      title: string;
      raw: Record<string, unknown>;
    }[];
    for (const { board, title, raw } of fixtures) {
      const raw2 = { ...raw, description: raw.description ?? `<p>${title}: you must hold a current driver licence.</p>` };
      assert.deepEqual(storedRaw(title, storedRaw(title, raw2)), storedRaw(title, raw2), board);
    }
  });
});

describe("changesOnRereading", () => {
  const job = (title: string, raw: Record<string, unknown>) => ({ id: "j", title, employment_type: null, raw_data: raw });

  it("gives nothing for a job the current rules read the same, and only what changed otherwise", () => {
    const raw = { description: "Join our team." };
    const read = storedRaw("Intermediate Accountant", raw);
    assert.equal(changesOnRereading(job("Intermediate Accountant", { ...raw, ...read, ad: "kept" })), null);
    const stale = { ...raw, ...read, facts: {}, ad: "kept" };
    assert.deepEqual(changesOnRereading(job("Intermediate Accountant", stale)), { facts: read.facts });
    assert.deepEqual(read.facts, { level: "mid" });
  });
});
