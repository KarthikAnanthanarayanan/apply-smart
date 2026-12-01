import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { ParsedResumeSchema, ResumeProfileSchema } from "../profile.js";
import { buildScoringInstruction } from "../../ai/prompts/jobScoring.js";
import { RESUME_PARSING_INSTRUCTION } from "../../ai/prompts/resumeParsing.js";

const OLDER_PROFILE = {
  full_name: "Jane Citizen",
  summary: "Builds web apps.",
  city: "Sydney",
  state: "New South Wales",
  level: "junior",
  years_experience: 1,
  suggested_roles: ["Software Engineer"],
  skills: ["React"],
  experience: [],
  education: ["Bachelor of IT, UTS (2025)"],
};

describe("ResumeProfileSchema", () => {
  it("reads a profile parsed before projects were asked for", () => {
    assert.deepEqual(ResumeProfileSchema.parse(OLDER_PROFILE).projects, []);
  });

  it("reads a profile parsed when work rights were asked for, dropping them", () => {
    const parsed = ResumeProfileSchema.parse({ ...OLDER_PROFILE, projects: [], work_rights: "visa" });
    assert.equal("work_rights" in parsed, false);
  });

  it("never keeps the candidate's name, which the parsing rules forbid returning", () => {
    assert.equal("full_name" in ResumeProfileSchema.parse(OLDER_PROFILE), false);
  });
});

describe("ParsedResumeSchema", () => {
  it("asks Gemini for every field the parsing rules describe, projects included, and never for work rights", () => {
    const schema = z.toJSONSchema(ParsedResumeSchema, { target: "draft-2020-12" }) as {
      required: string[];
      properties: Record<string, { default?: unknown }>;
    };
    for (const field of ["projects", "experience", "education", "skills", "suggested_roles", "summary"]) {
      assert.ok(schema.required.includes(field), `${field} isn't required`);
      assert.ok(RESUME_PARSING_INSTRUCTION.includes(field), `the rules don't mention ${field}`);
    }
    assert.equal(schema.properties.full_name, undefined);
    assert.equal(schema.properties.projects!.default, undefined);
    assert.equal(schema.properties.work_rights, undefined);
    assert.doesNotMatch(RESUME_PARSING_INSTRUCTION, /work_rights|citizen|visa/i);
  });

  it("refuses an answer without projects", () => {
    assert.equal(ParsedResumeSchema.safeParse(OLDER_PROFILE).success, false);
  });
});

describe("buildScoringInstruction", () => {
  const candidate = (resume: object) => ({
    resume: ResumeProfileSchema.parse({ ...OLDER_PROFILE, ...resume }),
    wantedRoles: ["Software Engineer"],
    level: "junior",
  });

  it("describes the candidate's projects", () => {
    const instruction = buildScoringInstruction(
      candidate({
        projects: [{ name: "Job scraper", description: "Collects 5,000 listings nightly", tools: ["Node.js", "Postgres"] }],
      }),
    );
    assert.match(instruction, /- Projects:\n {2}- Job scraper: Collects 5,000 listings nightly \(Node\.js, Postgres\)/);
  });

  it("never passes work rights, even from an older profile that has them, and forbids notes about them", () => {
    const instruction = buildScoringInstruction(candidate({ work_rights: "permanent_resident" }));
    assert.doesNotMatch(instruction, /Work rights:|permanent resident/i);
    assert.doesNotMatch(instruction, /Good: "They need Australian citizenship/);
    assert.match(instruction, /Never write a note about citizenship, permanent residency, visas, work rights or security clearance/);
  });

  it("gives today's date in Sydney so year-of-study rules can be worked out", () => {
    // 1 Dec 2026 14:00 UTC is already 2 December in Sydney.
    const instruction = buildScoringInstruction(candidate({}), new Date("2026-12-01T14:00:00Z"));
    assert.match(instruction, /Today is 2 December 2026\./);
    assert.match(instruction, /Eligibility is a check only when their details show they don't meet it, or don't say/);
  });

  it("leaves out where they live and tells Gemini a job's location doesn't count", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.doesNotMatch(instruction, /Lives in|New South Wales|Sydney/);
    assert.match(instruction, /Where a job is doesn't matter: never lower a score, add a check or mention moving/);
  });

  it("says when there are no projects to go on", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.match(instruction, /- Projects:\n {2}- none stated/);
  });
});
