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
  it("reads a profile parsed before projects and work rights were asked for", () => {
    const parsed = ResumeProfileSchema.parse(OLDER_PROFILE);
    assert.deepEqual(parsed.projects, []);
    assert.equal(parsed.work_rights, null);
  });

  it("never keeps the candidate's name, which the parsing rules forbid returning", () => {
    assert.equal("full_name" in ResumeProfileSchema.parse(OLDER_PROFILE), false);
  });
});

describe("ParsedResumeSchema", () => {
  it("asks Gemini for every field the parsing rules describe, projects and work rights included", () => {
    const schema = z.toJSONSchema(ParsedResumeSchema, { target: "draft-2020-12" }) as {
      required: string[];
      properties: Record<string, { default?: unknown }>;
    };
    for (const field of ["projects", "work_rights", "experience", "education", "skills", "suggested_roles", "summary"]) {
      assert.ok(schema.required.includes(field), `${field} isn't required`);
      assert.ok(RESUME_PARSING_INSTRUCTION.includes(field), `the rules don't mention ${field}`);
    }
    assert.equal(schema.properties.full_name, undefined);
    assert.equal(schema.properties.projects!.default, undefined);
    assert.equal(schema.properties.work_rights!.default, undefined);
  });

  it("refuses an answer without projects or work rights", () => {
    assert.equal(ParsedResumeSchema.safeParse(OLDER_PROFILE).success, false);
  });
});

describe("buildScoringInstruction", () => {
  const candidate = (resume: object) => ({
    resume: ResumeProfileSchema.parse({ ...OLDER_PROFILE, ...resume }),
    wantedRoles: ["Software Engineer"],
    level: "junior",
  });

  it("describes the candidate's projects and work rights", () => {
    const instruction = buildScoringInstruction(
      candidate({
        projects: [{ name: "Job scraper", description: "Collects 5,000 listings nightly", tools: ["Node.js", "Postgres"] }],
        work_rights: "permanent_resident",
      }),
    );
    assert.match(instruction, /- Projects:\n {2}- Job scraper: Collects 5,000 listings nightly \(Node\.js, Postgres\)/);
    assert.match(instruction, /- Work rights: Australian permanent resident/);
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

  it("says when there are no projects or work rights to go on", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.match(instruction, /- Projects:\n {2}- none stated/);
    assert.match(instruction, /- Work rights: not stated/);
  });
});
