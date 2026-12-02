import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { PhraseRow } from "../../../../../database/queries/feed.js";
import { clearSearchCache, interpretSearch, type InterpretDeps } from "../interpret.js";

const ROWS: PhraseRow[] = [
  { phrase: "registered nurse", kind: "role", id: "id-rn", label: "nurse responsible for general care" },
  { phrase: "software engineer", kind: "role", id: "id-sd", label: "software developer" },
  { phrase: "electrician", kind: "role", id: "id-el2", label: "industrial electrician" },
  { phrase: "electrician", kind: "role", id: "id-el1", label: "electrician" },
  { phrase: "data analyst", kind: "role", id: "id-da", label: "data analyst" },
  { phrase: "canva", kind: "company", id: "co-canva", label: "Canva" },
];

function deps(overrides: Partial<InterpretDeps> = {}) {
  const asked: string[][] = [];
  const ai: string[] = [];
  const d: InterpretDeps = {
    lookup: async (phrases) => {
      asked.push(phrases);
      return ROWS.filter((row) => phrases.includes(row.phrase));
    },
    askAi: async (text) => {
      ai.push(text);
      return { roles: [], keywords: [] };
    },
    aiAllowed: () => true,
    now: () => 0,
    ...overrides,
  };
  return { d, asked, ai };
}

describe("interpretSearch", () => {
  beforeEach(() => clearSearchCache());

  it("reads a role, a contract type and a place by rule, without Gemini", async () => {
    const { d, ai } = deps();
    const result = await interpretSearch("Registered nurses, part-time in Sydney", d);
    assert.deepEqual(result, {
      source: "rules",
      chips: [
        { kind: "type", label: "Part-time", param: "type", value: "part-time" },
        { kind: "place", label: "New South Wales", param: "state", value: "New South Wales" },
        { kind: "role", label: "Registered nurse roles", param: "role", value: "id-rn" },
      ],
    });
    assert.deepEqual(ai, []);
  });

  it("joins every standard title of a role into one chip, and reads remote and graduate", async () => {
    const { d } = deps();
    const result = await interpretSearch("remote graduate electrician jobs", d);
    assert.deepEqual(result.chips, [
      { kind: "type", label: "Graduate program", param: "type", value: "graduate" },
      { kind: "remote", label: "Remote", param: "remote", value: "true" },
      { kind: "role", label: "Electrician roles", param: "role", value: "id-el1,id-el2" },
    ]);
  });

  it("finds a company, and keeps words it doesn't know as a text search", async () => {
    const { d, ai } = deps();
    const result = await interpretSearch("data analyst at Canva using looker", d);
    assert.deepEqual(result.chips, [
      { kind: "role", label: "Data analyst roles", param: "role", value: "id-da" },
      { kind: "company", label: "Canva", param: "company", value: "Canva" },
      { kind: "text", label: "“looker”", param: "q", value: "looker" },
    ]);
    assert.deepEqual(ai, []);
  });

  it("asks Gemini only when the rules find no role or company, using the roles it maps", async () => {
    const ai: string[] = [];
    const { d } = deps({ askAi: async (text) => (ai.push(text), { roles: ["Software Engineer", "Kite Pilot"], keywords: ["react"] }) });
    const result = await interpretSearch("I like building websites with react, in Melbourne", d);
    assert.deepEqual(ai, ["i like building websites with react, in melbourne"]);
    assert.deepEqual(result, {
      source: "ai",
      chips: [
        { kind: "place", label: "Victoria", param: "state", value: "Victoria" },
        { kind: "role", label: "Software engineer roles", param: "role", value: "id-sd" },
        { kind: "text", label: "“react”", param: "q", value: "react" },
      ],
    });
  });

  it("searches the words of the roles Gemini names when none of them maps", async () => {
    const { d } = deps({ askAi: async () => ({ roles: ["Kite Pilot"], keywords: [] }) });
    assert.deepEqual((await interpretSearch("flying kites for a living", d)).chips, [
      { kind: "text", label: "“kite pilot”", param: "q", value: "kite pilot" },
    ]);
  });

  it("falls back to a text search when Gemini fails or its hourly allowance is used up", async () => {
    const failing = deps({ askAi: async () => Promise.reject(new Error("busy")) });
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.deepEqual((await interpretSearch("solar installer", failing.d)).chips, [
        { kind: "text", label: "“solar installer”", param: "q", value: "solar installer" },
      ]);
    } finally {
      console.warn = warn;
    }
    clearSearchCache();
    const capped = deps({ aiAllowed: () => false });
    assert.equal((await interpretSearch("solar installer", capped.d)).source, "rules");
    assert.deepEqual(capped.ai, []);
  });

  it("caches an answer, so the same words never ask twice within six hours", async () => {
    let now = 0;
    const ai: string[] = [];
    const { d } = deps({ now: () => now, askAi: async (text) => (ai.push(text), { roles: [], keywords: ["solar"] }) });
    await interpretSearch("Solar  stuff", d);
    await interpretSearch("solar stuff", d);
    assert.equal(ai.length, 1);
    now = 6 * 60 * 60_000 + 1;
    await interpretSearch("solar stuff", d);
    assert.equal(ai.length, 2);
  });

  it("returns nothing for blank text", async () => {
    const { d, asked } = deps();
    assert.deepEqual(await interpretSearch("   ", d), { chips: [], source: "rules" });
    assert.deepEqual(asked, []);
  });
});
