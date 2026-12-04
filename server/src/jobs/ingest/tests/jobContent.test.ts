import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { contentKey, contentText, storedRaw, withReadFacts } from "../jobContent.js";

describe("contentText", () => {
  it("is the job's title and what its ad says it involves and requires, as a document, boilerplate left out", () => {
    const text = contentText("Chef", {
      descriptionPlain: "About us\nWe are a family restaurant.\nWhat you'll do\nCook the menu.\nWhat you'll need\nTwo years on the line.",
    });
    assert.ok(text?.startsWith("title: Chef | text: "));
    assert.match(text!, /Cook the menu\./);
    assert.match(text!, /Two years on the line\./);
    assert.ok(text!.length <= 2_000 + "title:  | text: ".length);
  });

  it("is null for a job with nothing to embed", () => {
    assert.equal(contentText("Chef", {}), null);
  });
});

describe("withReadFacts", () => {
  it("adds the ad's facts and the key of its content, which jobs with the same content share", () => {
    const raw = { descriptionPlain: "You must hold a current driver licence." };
    const read = withReadFacts("Delivery Driver", raw);
    assert.deepEqual((read.facts as { credentials?: string[] }).credentials, ["driver_licence"]);
    assert.equal(read.content_key, contentKey(contentText("Delivery Driver", raw)!));
    assert.equal(withReadFacts("Delivery Driver", { ...raw }).content_key, read.content_key);
    assert.notEqual(withReadFacts("Courier", raw).content_key, read.content_key);
  });

  it("reads again what a job saved before had, and leaves no key on a job with no content", () => {
    const saved = withReadFacts("Delivery Driver", { descriptionPlain: "You must hold a current driver licence." });
    const edited = withReadFacts("Delivery Driver", { ...saved, descriptionPlain: "" });
    assert.equal(edited.content_key, undefined);
    assert.deepEqual(edited.facts, withReadFacts("Delivery Driver", {}).facts);
    assert.equal(edited.descriptionPlain, "");
  });
});

describe("storedRaw", () => {
  it("keeps the ad's text, what was read from it and its source, and nothing else", () => {
    const raw = { descriptionPlain: "Drive", lists: [], facts: {}, content_key: "k", source: "prosple", location: "Sydney", id: 7 };
    assert.deepEqual(storedRaw(raw), { descriptionPlain: "Drive", lists: [], facts: {}, content_key: "k", source: "prosple" });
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
