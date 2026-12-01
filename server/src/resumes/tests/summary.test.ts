import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readProfile } from "../parseResume.js";
import type { generateStructured } from "../../ai/llm/structured.js";
import { summaryNamesCandidate, withoutCandidate } from "../summary.js";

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

describe("withoutCandidate", () => {
  it("drops only the sentences that name them", () => {
    assert.equal(
      withoutCandidate("Jane Citizen is a CPA. Strongest at month-end close. She cut it to 6 days.", "Jane Citizen"),
      "Strongest at month-end close.",
    );
  });

  it("keeps a number's decimal point inside its sentence", () => {
    assert.equal(withoutCandidate("Jane is a CPA. Cut close by 4.5 days in Xero.", "Jane Citizen"), "Cut close by 4.5 days in Xero.");
  });
});

describe("readProfile", () => {
  const profile = (summary: string) => ({
    summary,
    city: null,
    state: null,
    level: "mid",
    years_experience: 4,
    suggested_roles: ["Accountant"],
    skills: [],
    experience: [],
    education: [],
    projects: [],
    candidate_name: "Jane Citizen",
  });
  const fake = (...summaries: string[]) => {
    const calls = { count: 0 };
    const generate = (async () => profile(summaries[calls.count++]!)) as unknown as typeof generateStructured;
    return { calls, generate };
  };

  it("asks once when the summary leaves the name out, and never stores the name", async () => {
    const { calls, generate } = fake("CPA in retail. Strongest at close.");
    const result = await readProfile("Resume", generate);
    assert.equal(calls.count, 1);
    assert.equal(result.summary, "CPA in retail. Strongest at close.");
    assert.equal("candidate_name" in result, false);
  });

  it("asks again when the summary names them", async () => {
    const { calls, generate } = fake("Jane Citizen is a CPA.", "CPA in retail. Strongest at close.");
    assert.equal((await readProfile("Resume", generate)).summary, "CPA in retail. Strongest at close.");
    assert.equal(calls.count, 2);
  });

  it("drops the naming sentences when the second answer names them too", async () => {
    const { calls, generate } = fake("Jane is a CPA.", "Jane Citizen is a CPA. Strongest at close.");
    assert.equal((await readProfile("Resume", generate)).summary, "Strongest at close.");
    assert.equal(calls.count, 2);
  });
});
