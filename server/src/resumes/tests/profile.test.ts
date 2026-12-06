import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ParsedResumeRequest, ParsedResumeSchema, ResumeProfileSchema } from "../profile.js";
import { buildResumeParsingInstruction } from "../../ai/prompts/resumeParsing.js";
import { responseJsonSchema } from "../../ai/llm/structured.js";

const RESUME_PARSING_INSTRUCTION = buildResumeParsingInstruction(new Date("2026-12-02T00:00:00Z"));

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
  education: [{ qualification: "Bachelor of IT", institution: "UTS", graduation_year: 2025, completed: true }],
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
    assert.equal("candidate_name" in ResumeProfileSchema.parse({ ...OLDER_PROFILE, candidate_name: "Jane Citizen" }), false);
  });

  it("trims text and drops empty skills, education, highlights, tools and projects", () => {
    const parsed = ResumeProfileSchema.parse({
      ...OLDER_PROFILE,
      skills: ["  React ", "", "   ", "Node.js"],
      education: [
        { qualification: " BIT ", institution: " UTS ", graduation_year: 2025, completed: true },
        { qualification: " ", institution: null, graduation_year: null, completed: true },
      ],
      experience: [{ title: " Developer ", company: " Acme ", start: "2024-01", end: null, highlights: [" Built X ", "", " "] }],
      projects: [
        { name: " Scraper ", description: " Collects jobs ", tools: [" Node.js ", ""] },
        { name: " ", description: "", tools: ["Python"] },
      ],
    });
    assert.deepEqual(parsed.skills, ["React", "Node.js"]);
    assert.deepEqual(parsed.education, [{ qualification: "BIT", institution: "UTS", graduation_year: 2025, completed: true }]);
    assert.equal(parsed.level, "entry", "a junior saved before there were three levels");
    assert.deepEqual(parsed.experience, [{ title: "Developer", company: "Acme", start: "2024-01", end: null, highlights: ["Built X"] }]);
    assert.deepEqual(parsed.projects, [{ name: "Scraper", description: "Collects jobs", tools: ["Node.js"] }]);
  });

  it("checks the limits after empty entries are dropped", () => {
    const highlights = ["a", "", "b", " ", "c", "d"];
    const role = { title: "Dev", company: null, start: null, end: null, highlights };
    assert.equal(ResumeProfileSchema.safeParse({ ...OLDER_PROFILE, experience: [role] }).success, true);
    const tooMany = { ...role, highlights: ["a", "b", "c", "d", "e"] };
    assert.equal(ResumeProfileSchema.safeParse({ ...OLDER_PROFILE, experience: [tooMany] }).success, false);
  });

  it("reads a parse saved before highlights were cut to two, with up to four a role", () => {
    const role = { title: "Dev", company: null, start: null, end: null, highlights: ["a", "b", "c", "d"] };
    assert.equal(ResumeProfileSchema.parse({ ...OLDER_PROFILE, experience: [role] }).experience[0]!.highlights.length, 4);
  });

  it("drops a role with no highlights only when it has no title either", () => {
    const role = (title: string, highlights: string[]) => ({ title, company: null, start: null, end: null, highlights });
    const parsed = ResumeProfileSchema.parse({
      ...OLDER_PROFILE,
      experience: [role("Nurse", ["", " "]), role(" ", ["Ran night shifts"]), role(" ", ["", " "])],
    });
    assert.deepEqual(
      parsed.experience.map((r) => [r.title, r.highlights]),
      [
        ["Nurse", []],
        ["", ["Ran night shifts"]],
      ],
    );
  });
});

describe("buildResumeParsingInstruction", () => {
  it("gives today's date in Sydney and has years worked out from the role dates", () => {
    const instruction = buildResumeParsingInstruction(new Date("2026-12-01T14:00:00Z"));
    assert.match(instruction, /Today is 2 December 2026\./);
    assert.match(instruction, /calculated from the start and end dates of the roles in experience, counting a current role up to today/);
    assert.match(instruction, /Never copy a number the resume states about itself/);
    assert.match(instruction, /level is the seniority .* the years_experience you calculated second/);
  });

  it("is the same on every day up to the date at its end, so Gemini can cache it", () => {
    const one = buildResumeParsingInstruction(new Date("2026-12-01T00:00:00Z"));
    const other = buildResumeParsingInstruction(new Date("2027-03-15T00:00:00Z"));
    const prefix = one.slice(0, one.lastIndexOf("Today is"));
    assert.ok(prefix.length > 1000);
    assert.ok(other.startsWith(prefix));
  });

  it("keeps suggested roles at or above their current role, distinct, and at least 3", () => {
    assert.match(RESUME_PARSING_INSTRUCTION, /never a title more junior than their current one/);
    assert.match(RESUME_PARSING_INSTRUCTION, /Never return synonyms, spelling variants, abbreviations/);
    assert.match(RESUME_PARSING_INSTRUCTION, /Always return at least 3 and at most 5\./);
    assert.match(RESUME_PARSING_INSTRUCTION, /"Software Engineer Intern", "Software Engineer", "Data Analyst Intern", "Data Analyst"/);
  });

  it("asks for a summary without a subject, name or pronouns", () => {
    assert.match(RESUME_PARSING_INSTRUCTION, /summary is two sentences without a subject/);
    assert.match(RESUME_PARSING_INSTRUCTION, /Never their name, and never a pronoun for them/);
    assert.doesNotMatch(RESUME_PARSING_INSTRUCTION, /third person/);
  });
});

describe("ParsedResumeSchema", () => {
  it("tells Gemini each list's limit, though the limit is checked after empty entries are dropped", () => {
    type ArraySchema = { maxItems?: number; items: { properties: Record<string, { maxItems?: number }> } };
    const schema = responseJsonSchema(ParsedResumeSchema) as { properties: Record<string, ArraySchema> };
    const { properties } = schema;
    assert.equal(properties.skills!.maxItems, 30);
    assert.equal(properties.education!.maxItems, 4);
    assert.equal(properties.experience!.maxItems, 8);
    assert.equal(properties.experience!.items.properties.highlights!.maxItems, 2);
    assert.equal(properties.projects!.maxItems, 6);
    assert.equal(properties.projects!.items.properties.tools!.maxItems, undefined);
  });

  it("asks Gemini for every field the parsing rules describe, projects included, and never for work rights", () => {
    const schema = responseJsonSchema(ParsedResumeSchema) as {
      required: string[];
      properties: Record<string, { default?: unknown }>;
    };
    for (const field of ["projects", "candidate_name", "experience", "education", "skills", "suggested_roles", "summary"]) {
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
  it("asks Gemini where they live, and reads a saved parse from before locations were asked for", () => {
    const schema = responseJsonSchema(ParsedResumeRequest) as { required: string[] };
    assert.ok(schema.required.includes("location"));
    assert.match(RESUME_PARSING_INSTRUCTION, /location is where they live now/);
    assert.match(RESUME_PARSING_INSTRUCTION, /Never a street address or postcode/);
    assert.equal(ResumeProfileSchema.parse({ ...OLDER_PROFILE, projects: [] }).location, undefined);
  });

  it("keeps a city and its state code, and drops a state that isn't one", () => {
    const read = (location: unknown) => ResumeProfileSchema.parse({ ...OLDER_PROFILE, projects: [], location }).location;
    assert.deepEqual(read({ city: "Geelong", state: "VIC", remote_only: false }), { city: "Geelong", state: "VIC", remote_only: false });
    assert.deepEqual(read({ city: "Auckland", state: "Auckland", remote_only: true }), {
      city: "Auckland",
      state: null,
      remote_only: true,
    });
  });
});

describe("resume parsing of qualifications", () => {
  it("asks for each qualification in parts, and whether it's finished", () => {
    assert.match(RESUME_PARSING_INSTRUCTION, /qualification: the qualification as named/);
    assert.match(RESUME_PARSING_INSTRUCTION, /completed: false while they're still studying for it/);
  });

  it("puts every licence and certification in skills, exactly as named", () => {
    assert.match(
      RESUME_PARSING_INSTRUCTION,
      /Every licence, registration, clearance and certification the resume names always goes in skills/,
    );
  });
});
