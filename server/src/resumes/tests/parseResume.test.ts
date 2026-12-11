import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import "../../../../database/env.js";
import pg from "pg";
import { supabase } from "../../../../database/client.js";
import { downloadResumeFile, uploadResumeFile, type ResumeRow } from "../../../../database/queries/resumes.js";
import { internshipsOnly, parseResume, readProfile } from "../parseResume.js";
import { academicYear } from "../../matching/factChecks.js";
import { buildResumeParsingInstruction } from "../../ai/prompts/resumeParsing.js";
import { pdfWith, RESUME_TEXT } from "./resumeText.js";

const { DATABASE_URL } = process.env;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Gemini answers every request with answer(), counted; every other request (Supabase) goes through.
const gemini = (answer: () => Response | Promise<Response>) => {
  const calls = { count: 0 };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input instanceof Request ? input.url : input).includes("generativelanguage.googleapis.com")) return realFetch(input, init);
    calls.count++;
    return answer();
  }) as typeof fetch;
  return calls;
};
const answerWith = (profile: unknown) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(profile) }] } }] });
const quietly = async <T>(run: () => Promise<T>): Promise<T> => {
  const { log, warn } = console;
  console.log = console.warn = () => {};
  try {
    return await run();
  } finally {
    Object.assign(console, { log, warn });
  }
};

// A PDF of the text, a line at a time.
const pdfOf = (text: string) =>
  pdfWith(
    deflateSync(
      Buffer.from(
        text
          .split("\n")
          .map((line, i) => `BT /F1 8 Tf 10 ${790 - i * 10} Td (${line.replace(/[\\()]/g, "\\$&")}) Tj ET`)
          .join("\n"),
      ),
    ),
  );

const PROFILE = {
  summary: "Electrician of eight years.",
  level: "mid",
  years_experience: 8,
  suggested_roles: ["Electrician"],
  skills: [],
  experience: [],
  education: [],
  projects: [],
  candidate_name: null,
};

// Against the database and Storage: a user's resumes, each with its file stored, parsed with Gemini's answers stubbed.
describe("parseResume", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
  });

  after(async () => {
    const { data } = await supabase.storage.from("resumes").list(user);
    if (data?.length) await supabase.storage.from("resumes").remove(data.map((file) => `${user}/${file.name}`));
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  // A resume of the user's, still parsing, uploaded at, with the file stored unless it's null.
  const resume = async (name: string, file: Uint8Array | null, uploadedAt = new Date().toISOString()): Promise<ResumeRow> => {
    const path = `${user}/${name}`;
    if (file) await uploadResumeFile(path, file, "application/pdf");
    const { rows } = await client.query<ResumeRow>(
      `insert into resumes (user_id, file_path, file_hash, uploaded_at, parse_status) values ($1, $2, $3, $4, 'parsing')
       returning id, user_id, file_path, file_hash, uploaded_at::text, parse_status`,
      [user, path, randomUUID(), uploadedAt],
    );
    return rows[0]!;
  };
  const statusOf = async (row: ResumeRow) =>
    (await client.query<{ parse_status: string }>("select parse_status from resumes where id = $1", [row.id])).rows[0]?.parse_status;
  const parse = (row: ResumeRow) => quietly(() => parseResume(async () => {}, { userId: user, resumeId: row.id }, false));

  it("deletes the file once its parse is saved, keeping only the parse and the file's path for its name", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    const row = await resume("saved.pdf", pdfOf(RESUME_TEXT));
    await parse(row);
    assert.deepEqual([calls.count, await statusOf(row), await downloadResumeFile(row.file_path)], [1, "ready", null]);
  });

  it("fails an invoice, a letter, an essay and a recipe without asking Gemini, and deletes the file", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    for (const text of [
      `TAX INVOICE\nInvoice number 10423\nDate 12/03/2026\nWidget x 4 $120.00\nTotal $132.00\n${"Payment due in 30 days\n".repeat(8)}`,
      `Dear Sir or Madam,\n${"I am writing to complain about the parking fines issued on 3 March 2026.\n".repeat(3)}Yours sincerely`,
      "The industrial revolution began in Britain around 1760 and moved work from homes to factories.\n".repeat(3),
      `Banana bread recipe from 2019.\n${"Mash the bananas and fold in the flour.\n".repeat(10)}`,
    ]) {
      const row = await resume("letter.pdf", pdfOf(text));
      await parse(row);
      assert.deepEqual([await statusOf(row), await downloadResumeFile(row.file_path)], ["failed", null], text.slice(0, 30));
    }
    assert.equal(calls.count, 0);
  });

  it("fails one whose file is already gone, asking for it again", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    const row = await resume("gone.pdf", null);
    await parse(row);
    assert.deepEqual([calls.count, await statusOf(row)], [0, "failed"]);
  });

  it("deletes the file of one a newer upload replaced, without parsing it", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    const older = await resume("older.pdf", pdfOf(RESUME_TEXT), "2026-12-02T00:00:00Z");
    await resume("newer.pdf", pdfOf(RESUME_TEXT));
    await parse(older);
    assert.deepEqual([calls.count, await statusOf(older), await downloadResumeFile(older.file_path)], [0, "failed", null]);
  });

  it("still fails the job, to be retried, when Gemini fails and the resume is there", async () => {
    gemini(() => new Response("{}", { status: 500 }));
    const row = await resume("retried.pdf", pdfOf(RESUME_TEXT));
    await assert.rejects(parse(row));
    assert.equal(await statusOf(row), "parsing");
  });

  it("stops quietly when the resume was deleted while it was parsed", async () => {
    const row = await resume("deleted.pdf", pdfOf(RESUME_TEXT));
    gemini(async () => {
      await client.query("delete from resumes where id = $1", [row.id]);
      return new Response("{}", { status: 500 });
    });
    await parse(row);
    assert.deepEqual([await statusOf(row), await downloadResumeFile(row.file_path)], [undefined, null]);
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
  const roles = async (graduationYear: number, suggested: string[]) => {
    gemini(() => answerWith(parsed(graduationYear, suggested)));
    return (await readProfile("Resume: ...")).suggested_roles;
  };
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
    gemini(() => answerWith({ ...parsed(2020, suggested), education: [] }));
    assert.deepEqual((await readProfile("Resume: ...")).suggested_roles, suggested);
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
