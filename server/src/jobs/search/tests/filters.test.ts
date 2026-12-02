import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JOB_TYPES, readJobFilters, searchWords } from "../filters.js";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

describe("readJobFilters", () => {
  it("passes no filter when the query has none", () => {
    const filters = readJobFilters({});
    assert.ok(filters.ok);
    assert.deepEqual(filters.args, {
      p_standard_titles: null,
      p_remote: null,
      p_state: null,
      p_title_patterns: null,
      p_company: null,
      p_words: null,
    });
  });

  it("reads every filter, joining repeated and comma-separated roles", () => {
    const filters = readJobFilters({
      role: [`${ID_B},${ID_A}`, ID_A],
      type: ["internship", "graduate"],
      remote: ["true"],
      state: ["vic"],
      company: [" Canva "],
      q: ["React  100%_off"],
    });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args, {
      p_standard_titles: [ID_A, ID_B],
      p_remote: true,
      p_state: "Victoria",
      p_title_patterns: [JOB_TYPES.graduate.pattern, JOB_TYPES.internship.pattern],
      p_company: "Canva",
      p_words: ["%react%", "%100%", "%off%"],
    });
  });

  it("keys the same filters the same however they're written", () => {
    const a = readJobFilters({ role: [`${ID_A},${ID_B}`], state: ["NSW"] });
    const b = readJobFilters({ role: [ID_B, ID_A], state: ["new south wales"] });
    assert.ok(a.ok && b.ok);
    assert.equal(a.key, b.key);
  });

  for (const [query, reason] of [
    [{ role: ["not-an-id"] }, /standard title id/],
    [{ type: ["weekend"] }, /type must be one of/],
    [{ remote: ["yes"] }, /remote must be true or false/],
    [{ state: ["California"] }, /isn't an Australian state/],
    [{ q: ["x".repeat(301)] }, /at most 300/],
  ] as [Record<string, string[]>, RegExp][]) {
    it(`refuses ${JSON.stringify(query)}`, () => {
      const filters = readJobFilters(query);
      assert.ok(!filters.ok);
      assert.match(filters.reason, reason);
    });
  }

  it("never passes a LIKE wildcard through, since words split on them", () => {
    const filters = readJobFilters({ q: ["%_\\ a%b"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args.p_words, ["%a%", "%b%"]);
  });

  it("keeps at most 8 distinct words", () => {
    const filters = readJobFilters({ q: ["a b c d e f g h i j a"] });
    assert.ok(filters.ok);
    assert.equal(filters.args.p_words!.length, 8);
  });
});

describe("searchWords", () => {
  it("splits on spaces and punctuation, keeping words like C#, C++, .NET and Node.js", () => {
    assert.deepEqual(searchWords("C#, C++ and .NET / Node.js — part-time!"), ["c#", "c++", "and", "net", "node.js", "part-time"]);
  });
});
