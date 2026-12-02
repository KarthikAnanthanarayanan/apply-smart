import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ParsedResumeSchema, ResumeProfileSchema } from "../profile.js";
import { buildNoteRewriteInstruction, buildScoringInstruction, meetsStudyStage, studyStage } from "../../ai/prompts/jobScoring.js";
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
    assert.equal("candidate_name" in ResumeProfileSchema.parse({ ...OLDER_PROFILE, candidate_name: "Jane Citizen" }), false);
  });

  it("trims text and drops empty skills, education, highlights, tools and projects", () => {
    const parsed = ResumeProfileSchema.parse({
      ...OLDER_PROFILE,
      skills: ["  React ", "", "   ", "Node.js"],
      education: [" BIT, UTS (2025) ", ""],
      experience: [{ title: " Developer ", company: " Acme ", start: "2024-01", end: null, highlights: [" Built X ", "", " "] }],
      projects: [
        { name: " Scraper ", description: " Collects jobs ", tools: [" Node.js ", ""] },
        { name: " ", description: "", tools: ["Python"] },
      ],
    });
    assert.deepEqual(parsed.skills, ["React", "Node.js"]);
    assert.deepEqual(parsed.education, ["BIT, UTS (2025)"]);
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

  it("keeps suggested roles at or above their current role", () => {
    assert.match(RESUME_PARSING_INSTRUCTION, /Never a title more junior than their current one/);
    assert.match(RESUME_PARSING_INSTRUCTION, /Bad, for a current Management Accountant: "Assistant Accountant"/);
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
    assert.equal(properties.experience!.items.properties.highlights!.maxItems, 4);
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

  it("never gives Gemini a count of their years, which it repeats as years in the advertised role", () => {
    const instruction = buildScoringInstruction(candidate({ years_experience: 1 }));
    assert.match(instruction, /- Level: junior\n/);
    assert.match(instruction, /never a count of years you work out yourself/);
  });

  it("bans every form of each banned word, names things as the resume does, and keeps checks to facts", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.match(instruction, /Never use these words in any form: "align" \("aligns", "aligned", "aligning", "alignment"\)/);
    assert.match(instruction, /Name employers, projects, courses and qualifications exactly as their details name them/);
    assert.match(instruction, /Each check names a requirement the ad states, and whether their resume shows it/);
    assert.match(instruction, /Never a question to them \("Check if you have\.\.\."/);
    assert.doesNotMatch(instruction, /your casual role at the café", "your Python/);
  });

  it("gives the rewrite the same banned words and rules", () => {
    const instruction = buildNoteRewriteInstruction(candidate({}));
    assert.match(instruction, /Never use these words in any form: "align"/);
    assert.match(instruction, /Never a question to them, an instruction, or general advice/);
    assert.match(instruction, /- Wants: Software Engineer/);
    assert.match(instruction, /A check held because it names a requirement their resume shows they meet becomes a genuine gap/);
  });

  it("never passes work rights, even from an older profile that has them, and forbids notes about them", () => {
    const instruction = buildScoringInstruction(candidate({ work_rights: "permanent_resident" }));
    assert.doesNotMatch(instruction, /Work rights:|permanent resident/i);
    assert.doesNotMatch(instruction, /Good: "They need Australian citizenship/);
    assert.match(
      instruction,
      /Never write a note, match or check, about: .*citizenship, permanent residency, visas, work rights or security clearance/,
    );
  });

  it("asks for any whole-number score, ranked by requirements met, with far-too-senior roles capped at 30", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.match(instruction, /Any whole number from 0 to 100 \(such as 73, 58 or 41\), not just multiples of 5/);
    assert.match(instruction, /within a band rank by how many of the job's stated requirements their details meet/);
    assert.match(instruction, /two or more levels above theirs .*: at most 30/);
    assert.match(
      instruction,
      /skill, qualification, registration, licence or amount of experience their details clearly don't show: at most 70/,
    );
  });

  it("raises experience for graduate roles only as the ad states it, and allows police and screening checks", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.match(
      instruction,
      /For graduate and intern roles, raise experience only when the ad explicitly asks for it, quoting the amount and kind/,
    );
    assert.match(instruction, /Never "you're entry level"/);
    assert.match(instruction, /Police checks, working with children checks and NDIS worker screening are fine as checks/);
    assert.match(instruction, /Don't lean on stock connectors like "is a strong match for" or "is relevant to"/);
    assert.match(instruction, /Open each note with what's specific to this job .*never a stock start like "This is a", "They require"/);
  });

  it("asks for at least one match and one check on every job, with the weak-job check as its why not", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.match(instruction, /at least one match and at least one check/);
    assert.match(instruction, /Every job gets at least one match: the most genuine positive, even on a weak job/);
    assert.match(
      instruction,
      /Every job gets at least one check: the most important gap or thing to confirm\. A check is always a genuine gap: never a requirement their resume shows they meet/,
    );
    assert.match(
      instruction,
      /On a strong job where they meet every stated requirement, use a "desirable" or "preferred" item that isn't on their resume, or else the most demanding stated requirement they only partly show/,
    );
    assert.match(instruction, /Label every match with meets_requirement .* and every check with resume_shows/);
    assert.match(
      instruction,
      /For a score under 40, give exactly one match .* and exactly one check: a short "why not" naming this job's specific mismatch/,
    );
    assert.doesNotMatch(instruction, /give no matches|or none\)/);
  });

  it("asks for variety across the request: no shared sentences or openings, each note tied to its own job's ad", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.match(instruction, /Within this request, never reuse a sentence, or start two notes the same way, across different jobs/);
    assert.match(instruction, /tie it each time to what that job's own ad asks for/);
    assert.match(
      instruction,
      /Use different details from their resume for different jobs where they have them: a different project, employer, course, tool or result/,
    );
    assert.match(instruction, /A "why not" names that job's own mismatch/);
    assert.match(instruction, /Never vary a note by swapping in synonyms or adding filler/);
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
    assert.match(
      instruction,
      /Where a job is never matters: never lower a score because of its city, state, office days, travel or remote setup/,
    );
    assert.match(
      instruction,
      /Never write a note, match or check, about: where they live or where the job is, being based anywhere, travel or travel radius, relocating, commuting/,
    );
  });

  it("says when there are no projects to go on", () => {
    const instruction = buildScoringInstruction(candidate({}));
    assert.match(instruction, /- Projects:\n {2}- none stated/);
  });
});

describe("studyStage", () => {
  const DEC_2026 = new Date("2026-12-02T01:00:00Z");
  const JUN_2026 = new Date("2026-06-15T01:00:00Z");

  it("says a student finishing next year is in their penultimate year this year, never counting from when they started", () => {
    const stage = studyStage(
      ["Bachelor of Computer Science, University of New South Wales (2027)", "HSC, Cabramatta High School (2023)"],
      DEC_2026,
    );
    assert.equal(
      stage,
      "- Study: Bachelor of Computer Science, University of New South Wales, finishing in November 2027: 2027 is their final year, 2026 is their penultimate year; 2026's teaching year is over, so the next year they start is 2027. A graduate intake starting in 2028 is theirs. They meet a requirement to be in their penultimate or final year, so it's a match, never a check.",
    );
    assert.doesNotMatch(stage!, /second year|four-year/);
  });

  it('reads "expected" and counts back from the year they finish during the year', () => {
    assert.match(
      studyStage(["Bachelor of Engineering, Monash University (expected 2028)"], JUN_2026)!,
      /finishing in November 2028: 2028 is their final year, 2027 is their penultimate year, 2026 is their third-last year; they're studying in 2026 now/,
    );
  });

  it("treats a qualification ending this year as their final year, finished once December comes", () => {
    const entry = ["Bachelor of Engineering (Honours) (Civil), The University of Queensland (completing November 2026)"];
    assert.match(
      studyStage(entry, JUN_2026)!,
      /finishing in November 2026, so 2026 is their final year and a graduate intake starting in 2027 is theirs/,
    );
    assert.match(studyStage(entry, DEC_2026)!, /finished in November 2026/);
    assert.match(studyStage(entry, JUN_2026)!, /They meet a requirement to be in their penultimate or final year/);
    assert.doesNotMatch(studyStage(entry, DEC_2026)!, /They meet a requirement/);
  });

  it("says they meet a penultimate-or-final-year requirement only from their penultimate year", () => {
    const entry = ["Bachelor of Engineering, Monash University (expected 2028)"];
    assert.doesNotMatch(studyStage(entry, JUN_2026)!, /They meet a requirement/);
    assert.match(studyStage(entry, DEC_2026)!, /They meet a requirement to be in their penultimate or final year/);
  });

  it("tells code whether they meet a penultimate-or-final-year requirement", () => {
    assert.equal(meetsStudyStage(["Bachelor of Computer Science, UNSW (expected 2027)"], DEC_2026), true);
    assert.equal(meetsStudyStage(["Bachelor of Engineering, Monash University (expected 2028)"], JUN_2026), false);
    assert.equal(meetsStudyStage(["Bachelor of Nursing, Deakin University (2025)"], DEC_2026), false);
  });

  it("says nothing for finished qualifications or none", () => {
    assert.equal(
      studyStage(["Bachelor of Nursing, Deakin University (2025)", "Certificate III in Electrotechnology (2014)"], DEC_2026),
      null,
    );
    assert.equal(studyStage(["Bachelor of Nursing, Deakin University (2026)"], DEC_2026), null);
    assert.equal(studyStage([], DEC_2026), null);
  });

  it("is in the scoring instruction, which tells Gemini to use it rather than count years itself", () => {
    const instruction = buildScoringInstruction(
      {
        resume: ResumeProfileSchema.parse({ ...OLDER_PROFILE, education: ["Bachelor of Computer Science, UNSW (expected 2027)"] }),
        wantedRoles: ["Software Engineer"],
        level: "entry",
      },
      DEC_2026,
    );
    assert.match(
      instruction,
      /- Study: Bachelor of Computer Science, UNSW, finishing in November 2027: 2027 is their final year, 2026 is their penultimate year/,
    );
    assert.match(instruction, /use it exactly and never count their year of study any other way/);
  });

  it('asks the resume parser to keep "expected" on unfinished qualifications', () => {
    assert.match(
      buildResumeParsingInstruction(DEC_2026),
      /"Qualification, Institution \(expected year\)" when they're still studying for it/,
    );
  });
});
