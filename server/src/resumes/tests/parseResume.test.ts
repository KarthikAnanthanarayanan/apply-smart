import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { looksLikeResume, parseDeps, parseResume, unreadableFileReason } from "../parseResume.js";
import type { ResumeRow } from "../../../../database/queries/resumes.js";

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
    file_name: "a.pdf",
    file_hash: "a",
    uploaded_at: "2026-12-02T00:00:00Z",
    parse_status: "parsing",
    parse_error: null,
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
  const personas = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../test-resumes/personas");

  it("takes every persona resume", () => {
    for (const file of readdirSync(personas).filter((name) => name.endsWith(".txt")))
      assert.equal(looksLikeResume(readFileSync(path.join(personas, file), "utf8")), true, file);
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
    file_name: "a.pdf",
    file_hash: "a",
    uploaded_at: "2026-12-02T00:00:00Z",
    parse_status: "parsing",
    parse_error: null,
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
  const run = async (text: string, row = resume()) => {
    const calls = { failed: [] as string[], parsed: 0, saved: 0, deleted: [] as string[] };
    const quiet = console.log;
    console.log = () => {};
    try {
      await parseResume(async () => {}, { userId: "u1", resumeId: row.id }, false, {
        ...parseDeps,
        loadResume: async () => row,
        loadLatestResume: async () => row,
        downloadResumeFile: async () => new Uint8Array(Buffer.from("%PDF-1.7\n")),
        extractText: async () => text,
        markResumeFailed: async (_id, reason) => void calls.failed.push(reason),
        saveParsedProfile: async () => {
          calls.saved++;
          return true;
        },
        deleteOlderResumes: async () => {},
        deleteResumeFile: async (r) => void calls.deleted.push(r.file_path!),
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
  const RESUME_TEXT = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../../test-resumes/personas/graduate_nurse.txt"),
    "utf8",
  );

  it("deletes the file once its parse is saved, keeping only the parse and the file's name", async () => {
    const calls = await run(RESUME_TEXT);
    assert.deepEqual([calls.parsed, calls.saved, calls.failed.length], [1, 1, 0]);
    assert.deepEqual(calls.deleted, ["u1/a.pdf"]);
  });

  it("fails a file that isn't a resume without asking Gemini", async () => {
    const calls = await run(`Banana bread recipe from 2019. ${"Mash the bananas and fold in the flour. ".repeat(10)}`);
    assert.equal(calls.parsed, 0);
    assert.match(calls.failed[0]!, /doesn't look like a resume/);
    assert.deepEqual(calls.deleted, []);
  });

  it("fails one whose file is already gone, asking for it again", async () => {
    const calls = await run(RESUME_TEXT, resume({ file_path: null }));
    assert.equal(calls.parsed, 0);
    assert.match(calls.failed[0]!, /upload it again/);
  });
});
