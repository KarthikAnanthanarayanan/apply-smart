import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { readProfile } from "../parseResume.js";
import { summaryNamesCandidate } from "../summary.js";

describe("summaryNamesCandidate", () => {
  it("finds any part of the name, or he or she", () => {
    assert.equal(summaryNamesCandidate("Liam Nguyen studies CS at UNSW.", "Liam Nguyen"), true);
    assert.equal(summaryNamesCandidate("Nguyen builds web apps.", "Liam Nguyen"), true);
    assert.equal(summaryNamesCandidate("CS student at UNSW. He is strongest at React.", null), true);
    assert.equal(summaryNamesCandidate("Strongest at her ward's wound care.", null), true);
  });

  it("leaves a subjectless summary alone, and a name that is also a word", () => {
    assert.equal(summaryNamesCandidate("CS student at UNSW. Strongest at React.", "Liam Nguyen"), false);
    assert.equal(summaryNamesCandidate("Engineer who will grant access fast.", "Will Grant"), false);
    assert.equal(summaryNamesCandidate("Shell scripting and theming.", "He Li"), false);
  });
});

describe("readProfile", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  // Gemini answers each request with the next of these summaries, in a profile naming Jane Citizen.
  const gemini = (...summaries: string[]) => {
    const calls = { count: 0 };
    globalThis.fetch = (async () => {
      const profile = {
        summary: summaries[calls.count++],
        level: "mid",
        years_experience: 4,
        suggested_roles: ["Accountant"],
        skills: [],
        experience: [],
        education: [],
        projects: [],
        candidate_name: "Jane Citizen",
      };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(profile) }] } }] });
    }) as typeof fetch;
    return calls;
  };
  const quietly = async <T>(run: () => Promise<T>): Promise<T> => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      return await run();
    } finally {
      console.warn = warn;
    }
  };

  it("asks once when the summary leaves the name out, and never stores the name", async () => {
    const calls = gemini("CPA in retail. Strongest at close.");
    const result = await readProfile("Resume");
    assert.equal(calls.count, 1);
    assert.equal(result.summary, "CPA in retail. Strongest at close.");
    assert.equal("candidate_name" in result, false);
  });

  it("asks again when the summary names them", async () => {
    const calls = gemini("Jane Citizen is a CPA.", "CPA in retail. Strongest at close.");
    assert.equal((await quietly(() => readProfile("Resume"))).summary, "CPA in retail. Strongest at close.");
    assert.equal(calls.count, 2);
  });

  it("drops only the sentences that name them when the second answer names them too", async () => {
    const calls = gemini("Jane is a CPA.", "Jane Citizen is a CPA. Strongest at month-end close. She cut it to 6 days.");
    assert.equal((await quietly(() => readProfile("Resume"))).summary, "Strongest at month-end close.");
    assert.equal(calls.count, 2);
  });

  it("keeps a number's decimal point inside its sentence", async () => {
    gemini("Jane is a CPA.", "Jane is a CPA. Cut close by 4.5 days in Xero.");
    assert.equal((await quietly(() => readProfile("Resume"))).summary, "Cut close by 4.5 days in Xero.");
  });
});
