import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  coreWords,
  jobSummaryText,
  roleSignals,
  roleSummaryText,
  stageRoleTitle,
  titleField,
  titleWords,
  wordOverlap,
} from "../signals.js";

describe("titleWords", () => {
  it("keeps a title's meaningful words without its stage and seniority words, places and work terms, singular", () => {
    assert.deepEqual(titleWords("graduate software engineers - sydney"), ["software", "engineer"]);
    assert.deepEqual(titleWords("senior accountant"), ["accountant"]);
    assert.deepEqual(titleWords("part time casual barista"), ["barista"]);
    assert.deepEqual(titleWords("registered nurse (rn) - aged care"), ["registered", "nurse", "rn", "aged", "care"]);
  });

  it("makes plurals singular, except words that only look plural", () => {
    assert.deepEqual(titleWords("facilities officer"), ["facility", "officer"]);
    assert.deepEqual(titleWords("nurses"), ["nurse"]);
    assert.deepEqual(titleWords("business analysis logistics"), ["business", "analysis", "logistics"]);
  });

  it("drops numbers, single letters and repeats, and gives [] for a title of nothing but noise", () => {
    assert.deepEqual(titleWords("nurse nurses 2 x"), ["nurse"]);
    assert.deepEqual(titleWords("full time position"), []);
    // A title that is only a stage word keeps it, as baseTitle keeps a title it would leave empty.
    assert.deepEqual(titleWords("graduate"), ["graduate"]);
  });
});

describe("coreWords", () => {
  it("keeps the words that name a field, not the kind of work or the student stage", () => {
    assert.deepEqual(coreWords(titleWords("software engineering intern")), ["software"]);
    assert.deepEqual(coreWords(titleWords("research engineer intern")), ["research"]);
    assert.deepEqual(coreWords(titleWords("business analyst intern")), ["business"]);
    assert.deepEqual(coreWords(titleWords("backend developer")), ["backend"]);
    assert.deepEqual(coreWords(["graduate", "engineer"]), []);
  });
});

describe("wordOverlap", () => {
  it("is the share of the role's words the job's title has", () => {
    assert.equal(wordOverlap(["registered", "nurse"], ["registered", "nurse", "icu"]), 1);
    assert.equal(wordOverlap(["registered", "nurse"], ["nurse", "unit", "manager"]), 0.5);
    assert.equal(wordOverlap(["registered", "nurse"], ["chef"]), 0);
  });

  it("is 0 for a role of no words", () => {
    assert.equal(wordOverlap([], ["nurse"]), 0);
  });
});

describe("titleField", () => {
  it("gives the field of a title's words, the first pattern that matches winning", () => {
    const cases: [string, string][] = [
      ["registered nurse", "health"],
      ["software engineer", "tech"],
      ["it support officer", "tech"],
      ["mechanical designer", "engineering"],
      ["civil engineer", "engineering"],
      ["graphic designer", "design"],
      ["electrician", "trades"],
      ["chef de partie", "hospitality"],
      ["high school teacher", "education"],
      ["marketing coordinator", "marketing"],
      ["accountant", "business"],
    ];
    for (const [title, field] of cases) assert.equal(titleField(title), field, title);
  });

  it("is other for a title no pattern knows", () => {
    assert.equal(titleField("astronaut"), "other");
  });
});

describe("summaries", () => {
  it("give a job's role, field, level and required credentials, credentials in a fixed order", () => {
    assert.equal(
      jobSummaryText("graduate registered nurse", { level: "entry", stage: "graduate", credentials: ["wwcc", "ahpra"] }),
      "Role: registered nurse. Field: health. Level: entry. Must-haves: AHPRA registration, working with children check.",
    );
  });

  it("say any level and no must-haves for a job that states neither", () => {
    assert.equal(jobSummaryText("chef", {}), "Role: chef. Field: hospitality. Level: any. Must-haves: none.");
  });

  it("give a senior job leading a team or an organisation as lead or executive", () => {
    const level = (facts: Parameters<typeof jobSummaryText>[1]) => jobSummaryText("accountant", facts).match(/Level: (\w+)/)![1];
    assert.deepEqual(
      [
        level({ level: "entry", stage: "internship" }),
        level({ level: "mid" }),
        level({ level: "senior", leads: "lead" }),
        level({ level: "senior", leads: "exec" }),
      ],
      ["entry", "mid", "lead", "executive"],
    );
  });

  it("give a role at the user's level with the credentials they hold, as a job like it would read", () => {
    const role = roleSummaryText("registered nurse", 0, new Set(["ahpra"] as const));
    assert.equal(role, jobSummaryText("registered nurse", { level: "entry", credentials: ["ahpra"] }));
    assert.match(roleSummaryText("registered nurse", 1, []), /Level: junior\./);
  });
});

describe("stageRoleTitle", () => {
  // Real internship and graduate program titles, normalised.
  for (const [title, role] of [
    ["software developer internship | application development", "software developer"],
    ["internship for a software engineer (algorithms) - newcastle based", "software engineer"],
    ["graduate software engineer (sydney)", "software engineer"],
    ["software engineer, eos (early-career/mid-level) - sydney", "software engineer"],
    ["sports consultancy and data analyst intern (futures sport & entertainment)", "sports consultancy and data analyst"],
    ["summer 2027 internship - hydrocarbons", "hydrocarbons"],
    ["graduate - service sales", "service sales"],
    ["graduate program - commercial graduate", "commercial"],
    ["intern, quantum applications", "quantum applications"],
    ["residential sales cadet | career pathway program", "residential sales"],
    ["new graduate community physiotherapist 2027 | sunshine coast", "community physiotherapist"],
  ] as const) {
    it(`reads "${title}" as "${role}"`, () => assert.equal(stageRoleTitle(title), role));
  }

  it("cuts only an internship's or graduate program's title in its summary", () => {
    const title = "software developer internship | application development";
    assert.equal(
      jobSummaryText(title, { level: "entry", stage: "internship" }),
      "Role: software developer. Field: tech. Level: entry. Must-haves: none.",
    );
    assert.equal(
      jobSummaryText("software developer | application development", { level: "entry" }),
      "Role: software developer | application development. Field: tech. Level: entry. Must-haves: none.",
    );
  });

  it("matches a plain job's summary when the internship names the same role", () => {
    const facts = { level: "entry" as const };
    assert.equal(
      jobSummaryText("internship for a software engineer (algorithms) - newcastle based", { ...facts, stage: "internship" }),
      jobSummaryText("software engineer", facts),
    );
  });
});

describe("roleSignals", () => {
  it("gives each role its words, field and summary, in order", () => {
    assert.deepEqual(roleSignals(["data analyst", "chef"], 1, []), [
      { words: ["data", "analyst"], field: "tech", summary: "Role: data analyst. Field: tech. Level: junior. Must-haves: none." },
      { words: ["chef"], field: "hospitality", summary: "Role: chef. Field: hospitality. Level: junior. Must-haves: none." },
    ]);
  });
});
