import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ResumeRow } from "../../../../database/queries/resumes.js";
import { mockFetch } from "../../ai/llm/client/fakeGemini.js";
import type { Requester } from "../../ai/llm/client/fairLine.js";
import { parseDeps, parseResume } from "../parseResume.js";
import type { ParseResumeData } from "../resumes.js";

process.env.GEMINI_API_KEY ||= "test-key";
process.env.GEMINI_MODEL = "primary-model";
process.env.GEMINI_FALLBACK_MODEL = "fallback-model";

const RESUME_TEXT = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../../test-resumes/personas/graduate_nurse.txt"),
  "utf8",
);
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const perMinute429 = () =>
  Response.json(
    {
      error: {
        code: 429,
        message: "quota",
        details: [{ violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel" }] }, { retryDelay: "0s" }],
      },
    },
    { status: 429 },
  );

// Gemini where the named models refuse every request (429) and the others answer as the mock does.
function gemini(refusing: string[]) {
  const models: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const model = String(input).match(/models\/([^:]+):/)![1]!;
    models.push(model);
    return refusing.includes(model) ? perMinute429() : mockFetch(input, init);
  }) as typeof fetch;
  return models;
}

const row = (): ResumeRow => ({
  id: "r1",
  user_id: "u1",
  file_path: "u1/a.pdf",
  file_name: "a.pdf",
  file_hash: "a",
  uploaded_at: "2026-12-02T00:00:00Z",
  parse_status: "parsing",
  parse_error: null,
});

async function parse(over: Partial<typeof parseDeps> = {}, data: ParseResumeData = { userId: "u1", resumeId: "r1" }) {
  const result = { saved: [] as unknown[], failed: [] as string[] };
  const resume = row();
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    await parseResume(async () => {}, data, false, {
      ...parseDeps,
      loadResume: async () => resume,
      loadLatestResume: async () => resume,
      downloadResumeFile: async () => new Uint8Array(Buffer.from("%PDF-1.7\n")),
      extractText: async () => RESUME_TEXT,
      markResumeFailed: async (_id, reason) => void result.failed.push(reason),
      saveParsedProfile: async (_id, profile) => {
        result.saved.push(profile);
        return true;
      },
      deleteOlderResumes: async () => {},
      deleteResumeFile: async () => {},
      ...over,
    });
  } finally {
    console.log = log;
    console.warn = warn;
  }
  return result;
}

describe("parseResume when Gemini refuses (429)", () => {
  it("saves the fallback model's answer, validated as the first model's would be", async () => {
    gemini([]);
    const usual = await parse();
    const models = gemini(["primary-model"]);
    const failedOver = await parse();
    assert.deepEqual(models, ["primary-model", "primary-model", "fallback-model"]);
    assert.equal(failedOver.saved.length, 1);
    assert.deepEqual(failedOver.saved, usual.saved);
    assert.deepEqual(failedOver.failed, []);
  });

  it("tells the user to upload again when the fallback refuses too, without leaving it to retries", async () => {
    const models = gemini(["primary-model", "fallback-model"]);
    const result = await parse(); // resolves: nothing for pg-boss to retry
    assert.deepEqual(models, ["primary-model", "primary-model", "fallback-model", "fallback-model"]);
    assert.deepEqual(result.saved, []);
    assert.deepEqual(result.failed, ["We couldn't read your resume just now. Please upload it again."]);
  });
});

describe("parseResume's place in the line", () => {
  const asked = (requesters: Requester[], fail = false) => ({
    readProfile: async (_contents: string, requester: Requester) => {
      requesters.push(requester);
      if (fail) throw new Error("Gemini returned HTTP 500");
      return {
        summary: "s",
        level: "entry",
        years_experience: 0,
        suggested_roles: ["Nurse"],
        skills: [],
        experience: [],
        education: [],
        projects: [],
      } as never;
    },
  });

  it("is a first try for a new upload, and a retry when pg-boss runs the job again or the file is a re-upload", async () => {
    const requesters: Requester[] = [];
    await assert.rejects(parse(asked(requesters, true)), /HTTP 500/);
    await parse(asked(requesters)); // pg-boss's retry of the same job
    await parse(asked(requesters)); // a later upload of it, parsed: first again
    await parse(asked(requesters), { userId: "u1", resumeId: "r1", reparse: true });
    assert.deepEqual(requesters, [
      { key: "u1", again: false },
      { key: "u1", again: true },
      { key: "u1", again: false },
      { key: "u1", again: true },
    ]);
  });
});
