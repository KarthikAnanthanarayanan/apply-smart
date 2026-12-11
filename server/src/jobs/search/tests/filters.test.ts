import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readJobFilters } from "../filters.js";

describe("readJobFilters", () => {
  it("passes no filter when the query has none", () => {
    const filters = readJobFilters({});
    assert.ok(filters.ok);
    assert.deepEqual(filters.args, { p_words: null, p_states: null, p_modes: null, p_types: null });
  });

  it("turns state codes into the full names jobs hold, and keys the same filters the same in any order", () => {
    const a = readJobFilters({ state: ["VIC", "NSW", "VIC"], mode: ["remote"], type: ["internship", "graduate"] });
    const b = readJobFilters({ state: ["NSW", "VIC"], mode: ["remote"], type: ["graduate", "internship"] });
    assert.ok(a.ok && b.ok);
    assert.deepEqual(a.args, {
      p_words: null,
      p_states: ["New South Wales", "Victoria"],
      p_modes: ["remote"],
      p_types: ["graduate", "internship"],
    });
    assert.equal(a.key, b.key);
  });

  it("refuses a state, mode or type it doesn't know", () => {
    for (const query of [{ state: ["Victoria"] }, { mode: ["office"] }, { type: ["fixed_term"] }]) {
      const filters = readJobFilters(query);
      assert.ok(!filters.ok);
    }
  });

  it("turns the keywords into one word-start pattern per distinct word, using the last q", () => {
    const filters = readJobFilters({ q: ["ignored", "React  react 100%_off c++"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args.p_words, ["(^|\\W)react", "(^|\\W)100", "(^|\\W)off", "(^|\\W)c\\+\\+"]);
  });

  it("keys the same keywords the same", () => {
    const a = readJobFilters({ q: ["Nurse"] });
    const b = readJobFilters({ q: [" nurse "] });
    assert.ok(a.ok && b.ok);
    assert.equal(a.key, b.key);
  });

  it("refuses keywords over 300 characters", () => {
    const filters = readJobFilters({ q: ["x".repeat(301)] });
    assert.ok(!filters.ok);
    assert.match(filters.reason, /at most 300/);
  });

  it("never passes a wildcard through, since words split on them", () => {
    const filters = readJobFilters({ q: ["%_\\ a%b"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args.p_words, ["(^|\\W)a", "(^|\\W)b"]);
  });

  it("splits on spaces and punctuation, keeping words like C#, C++, .NET and Node.js", () => {
    const filters = readJobFilters({ q: ["C#, C++ and .NET / Node.js — part-time!"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args.p_words, [
      "(^|\\W)c#",
      "(^|\\W)c\\+\\+",
      "(^|\\W)and",
      "(^|\\W)net",
      "(^|\\W)node\\.js",
      "(^|\\W)part-time",
    ]);
  });

  it("keeps at most 8 distinct words", () => {
    const filters = readJobFilters({ q: ["a b c d e f g h i j a"] });
    assert.ok(filters.ok);
    assert.equal(filters.args.p_words!.length, 8);
  });
});
