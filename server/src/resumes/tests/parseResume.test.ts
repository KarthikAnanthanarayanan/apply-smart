import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { internshipsOnly, looksLikeResume, parseDeps, parseResume, readProfile, unreadableFileReason } from "../parseResume.js";
import { academicYear } from "../../matching/factChecks.js";
import { buildResumeParsingInstruction } from "../../ai/prompts/resumeParsing.js";
import type { ResumeRow } from "../../../../database/queries/resumes.js";
import { RESUME_TEXT } from "./resumeText.js";

describe("unreadableFileReason", () => {
  it("tells the user the reader's own reasons", () => {
    assert.equal(unreadableFileReason(new Error("it needed too much memory")), "The file couldn't be read: it needed too much memory");
    assert.equal(
      unreadableFileReason(new Error("The file is too large to read.")),
      "The file couldn't be read: The file is too large to read.",
    );
    assert.equal(
      unreadableFileReason(new Error("reading it took longer than 30s")),
      "The file couldn't be read: reading it took longer than 30s",
    );
  });

  it("keeps other errors, which can hold server paths, out of the message the user sees", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.equal(
        unreadableFileReason(new Error("Cannot find module '/srv/app/server/src/resumes/extractTextWorker.ts'")),
        "The file couldn't be read.",
      );
    } finally {
      console.warn = warn;
    }
  });
});

describe("parseResume when the resume goes while it's parsed", () => {
  const row: ResumeRow = {
    id: "r1",
    user_id: "u1",
    file_path: "u1/a.pdf",
    file_hash: "a",
    uploaded_at: "2026-12-02T00:00:00Z",
    parse_status: "parsing",
  };
  const deps = (stillThere: () => boolean, failed: string[]) => ({
    ...parseDeps,
    loadResume: async () => (stillThere() ? row : null),
    loadLatestResume: async () => row,
    downloadResumeFile: async (): Promise<Uint8Array> => {
      throw new Error("Could not download resume: Object not found");
    },
    markResumeFailed: async (_id: string, reason: string) => {
      failed.push(reason);
    },
  });

  it("stops quietly when the account was deleted after the parse started", async () => {
    let loads = 0;
    const failed: string[] = [];
    const log = console.log;
    console.log = () => {};
    try {
      await parseResume(
        async () => {},
        { userId: "u1", resumeId: "r1" },
        false,
        deps(() => ++loads === 1, failed),
      );
    } finally {
      console.log = log;
    }
    assert.deepEqual(failed, []);
  });

  it("still fails the job, to be retried, when the resume is there", async () => {
    const failed: string[] = [];
    await assert.rejects(
      parseResume(
        async () => {},
        { userId: "u1", resumeId: "r1" },
        false,
        deps(() => true, failed),
      ),
      /Object not found/,
    );
    assert.deepEqual(failed, []);
  });
});

describe("looksLikeResume", () => {
  it("takes a full resume", () => {
    assert.equal(looksLikeResume(RESUME_TEXT), true);
  });

  it("takes a short resume with one section, a year and an email", () => {
    assert.equal(looksLikeResume("Jo Citizen\njo@example.com\nExperience\nBarista, Bean Co, 2023 - now\nServed 200 customers a day"), true);
  });

  it("refuses an invoice, a letter, an essay and a recipe, which Gemini then never reads", () => {
    const notResumes = [
      "TAX INVOICE\nInvoice number 10423\nDate 12/03/2026\nWidget x 4 $120.00\nGST $12.00\nTotal $132.00\nPayment due within 30 days",
      "Dear Sir or Madam,\nI am writing to complain about the parking fines issued on 3 March 2026 outside my house. Yours sincerely",
      "The industrial revolution began in Britain around 1760 and changed how goods were made, moving work from homes to factories.",
      "Banana bread\nIngredients: 3 ripe bananas, 2 cups flour, 1 tsp bicarb soda\nMethod: mash the bananas, fold in the flour, bake for 50 minutes.",
    ];
    for (const text of notResumes) assert.equal(looksLikeResume(text), false, text.slice(0, 30));
  });
});

describe("parseResume of a readable file", () => {
  const resume = (over: Partial<ResumeRow> = {}): ResumeRow => ({
    id: "r1",
    user_id: "u1",
    file_path: "u1/a.pdf",
    file_hash: "a",
    uploaded_at: "2026-12-02T00:00:00Z",
    parse_status: "parsing",
    ...over,
  });
  const PROFILE = {
    summary: "s",
    level: "entry",
    years_experience: 0,
    suggested_roles: ["Nurse"],
    skills: [],
    experience: [],
    education: [],
    projects: [],
  };
  const run = async (text: string, row = resume(), latest = row) => {
    const calls = { failed: [] as string[], parsed: 0, saved: 0, deleted: [] as string[] };
    const quiet = console.log;
    console.log = () => {};
    try {
      await parseResume(async () => {}, { userId: "u1", resumeId: row.id }, false, {
        ...parseDeps,
        loadResume: async () => row,
        loadLatestResume: async () => latest,
        downloadResumeFile: async (path) => (path === "u1/gone.pdf" ? null : new Uint8Array(Buffer.from("%PDF-1.7\n"))),
        extractText: async () => text,
        markResumeFailed: async (_id, reason) => void calls.failed.push(reason),
        saveParsedProfile: async () => {
          calls.saved++;
          return true;
        },
        deleteOlderResumes: async () => {},
        deleteResumeFile: async (r) => void calls.deleted.push(r.file_path),
        readProfile: async () => {
          calls.parsed++;
          return PROFILE as never;
        },
      });
    } finally {
      console.log = quiet;
    }
    return calls;
  };

  it("deletes the file once its parse is saved, keeping only the parse and the file's path for its name", async () => {
    const calls = await run(RESUME_TEXT);
    assert.deepEqual([calls.parsed, calls.saved, calls.failed.length], [1, 1, 0]);
    assert.deepEqual(calls.deleted, ["u1/a.pdf"]);
  });

  it("fails a file that isn't a resume without asking Gemini", async () => {
    const calls = await run(`Banana bread recipe from 2019. ${"Mash the bananas and fold in the flour. ".repeat(10)}`);
    assert.equal(calls.parsed, 0);
    assert.match(calls.failed[0]!, /doesn't look like a resume/);
    assert.deepEqual(calls.deleted, ["u1/a.pdf"]);
  });

  it("fails one whose file is already gone, asking for it again", async () => {
    const calls = await run(RESUME_TEXT, resume({ file_path: "u1/gone.pdf" }));
    assert.equal(calls.parsed, 0);
    assert.match(calls.failed[0]!, /upload it again/);
  });

  it("deletes the file of one a newer upload replaced, without parsing it", async () => {
    const newer = resume({ id: "r2", file_path: "u1/b.pdf", uploaded_at: "2026-12-03T00:00:00Z" });
    const calls = await run(RESUME_TEXT, resume(), newer);
    assert.deepEqual([calls.parsed, calls.saved], [0, 0]);
    assert.match(calls.failed[0]!, /newer resume/);
    assert.deepEqual(calls.deleted, ["u1/a.pdf"]);
  });
});

describe("a student's suggested roles", () => {
  const parsed = (graduationYear: number, roles: string[]) => ({
    summary: "Studies computer science.",
    level: "entry",
    years_experience: 0,
    suggested_roles: roles,
    skills: [],
    experience: [],
    education: [{ qualification: "Bachelor of Computer Science", institution: null, graduation_year: graduationYear, completed: false }],
    projects: [],
    candidate_name: null,
  });
  const roles = async (graduationYear: number, suggested: string[]) =>
    (await readProfile("Resume: ...", (async () => parsed(graduationYear, suggested)) as never)).suggested_roles;
  const thisAcademicYear = academicYear(new Date());

  it("are internships only, more than a year from finishing: a plain, graduate or junior title becomes its internship", async () => {
    assert.deepEqual(
      await roles(thisAcademicYear + 1, [
        "Software Engineer Intern",
        "Software Engineer",
        "Graduate Data Analyst",
        "Junior UX Designer",
        "Cybersecurity Internship",
      ]),
      ["Software Engineer Intern", "Data Analyst Intern", "UX Designer Intern", "Cybersecurity Internship"],
    );
  });

  it("keep graduate and entry roles within a year of finishing, and for anyone not studying", async () => {
    const suggested = ["Software Engineer Intern", "Software Engineer", "Data Analyst"];
    assert.deepEqual(await roles(thisAcademicYear, suggested), suggested);
    assert.deepEqual(
      (await readProfile("Resume: ...", (async () => ({ ...parsed(2020, suggested), education: [] })) as never)).suggested_roles,
      suggested,
    );
  });

  it("are asked for as at least 3 distinct internship tracks, with the first graduation year that's more than a year away", () => {
    const instruction = buildResumeParsingInstruction(new Date("2026-12-06T00:00:00+11:00"));
    assert.match(instruction, /A student expecting to finish in 2028 or later is more than a year from finishing\.$/);
    assert.match(buildResumeParsingInstruction(new Date("2026-06-15T00:00:00+10:00")), /finish in 2027 or later/);
    assert.match(instruction, /internships only/);
    assert.match(instruction, /at least 3 tracks/);
    assert.match(instruction, /never a specialisation or subset of another/);
  });

  it("read the same once made internships are one", () => {
    assert.deepEqual(internshipsOnly(["Software Engineer", "Graduate Software Engineer", "software engineer intern"]), [
      "Software Engineer Intern",
    ]);
  });
});
