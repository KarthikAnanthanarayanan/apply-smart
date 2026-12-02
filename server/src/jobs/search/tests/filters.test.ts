import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readJobFilters, searchWords } from "../filters.js";

describe("readJobFilters", () => {
  it("passes no filter when the query has none", () => {
    const filters = readJobFilters({});
    assert.ok(filters.ok);
    assert.deepEqual(filters.args, { p_words: null });
  });

  it("turns the keywords into one pattern per distinct word, using the last q", () => {
    const filters = readJobFilters({ q: ["ignored", "React  react 100%_off"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args, { p_words: ["%react%", "%100%", "%off%"] });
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
