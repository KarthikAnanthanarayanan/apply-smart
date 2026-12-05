import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ResumeRow } from "../../../../database/queries/resumes.js";
import { mockFetch } from "../../ai/llm/client/fakeGemini.js";
import { DEFAULT_GENERATE_MAX_IN_FLIGHT, DEFAULT_GENERATE_REQUESTS_PER_MINUTE } from "../../ai/llm/client/generationSettings.js";
import { PARSE_CONCURRENCY } from "../parseConcurrency.js";
import { parseDeps, parseResume } from "../parseResume.js";
import type { ParseResumeData } from "../resumes.js";
import { uploadResume, type ResumeStore } from "../uploadResume.js";

process.env.GEMINI_API_KEY ||= "test-key";
process.env.GEMINI_MODEL = "primary-model";
process.env.GEMINI_FALLBACK_MODEL = "fallback-model";

const PARSE_MS = 300; // how long the mocked Gemini takes to read one resume
const USERS = 50;
const RESUME_TEXT = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../../test-resumes/personas/graduate_nurse.txt"),
  "utf8",
);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.GEMINI_GENERATE_MAX_IN_FLIGHT;
});

// Gemini answering every parse after PARSE_MS, with the mock's schema-built answer, recording what it was sent.
function slowGemini() {
  const seen = { inFlight: 0, maxInFlight: 0, sentAt: [] as number[], users: new Set<string>(), userOverlap: 0 };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const user = String(init?.body).match(/user-(\d+)/)?.[0] ?? "?";
    if (seen.users.has(user)) seen.userOverlap++;
    seen.users.add(user);
    seen.inFlight++;
    seen.maxInFlight = Math.max(seen.maxInFlight, seen.inFlight);
    seen.sentAt.push(Date.now());
    try {
      await sleep(PARSE_MS);
      return await mockFetch(input, init);
    } finally {
      seen.inFlight--;
      seen.users.delete(user);
    }
  }) as typeof fetch;
  return seen;
}

// The database, storage and pg-boss in memory: uploads are stored and queued, and PARSE_CONCURRENCY handlers take
// queued parses as the worker's do.
function app() {
  const rows = new Map<string, ResumeRow>();
  const files = new Map<string, Uint8Array>();
  const doneAt = new Map<string, number>();
  const queue: ParseResumeData[] = [];
  const running: Promise<void>[] = [];
  let handlers = 0;
  const latest = (userId: string) => [...rows.values()].filter((r) => r.user_id === userId).at(-1) ?? null;
  const find = (match: { id: string } | { user_id: string; file_hash: string }) =>
    "id" in match
      ? (rows.get(match.id) ?? null)
      : ([...rows.values()].find((r) => r.user_id === match.user_id && r.file_hash === match.file_hash) ?? null);

  const store: ResumeStore = {
    claimResumeParse: async () => true,
    loadResume: async (match) => find(match),
    loadLatestResume: async (userId) => latest(userId),
    createProfileIfMissing: async () => {},
    uploadResumeFile: async (filePath, bytes) => void files.set(filePath, bytes),
    insertResume: async (userId, filePath, fileHash, fileName) => {
      const id = `resume-${rows.size + 1}`;
      rows.set(id, {
        id,
        user_id: userId,
        file_path: filePath,
        file_name: fileName,
        file_hash: fileHash,
        uploaded_at: new Date().toISOString(),
        parse_status: "parsing",
        parse_error: null,
      });
    },
    removeResumeFiles: async (paths) => paths.forEach((p) => files.delete(p)),
    updateResume: async (id, update) => {
      Object.assign(rows.get(id)!, update);
      return rows.get(id)!.uploaded_at;
    },
    deleteOlderResumes: async () => {},
  };

  const deps: typeof parseDeps = {
    ...parseDeps,
    loadResume: store.loadResume,
    loadLatestResume: store.loadLatestResume,
    downloadResumeFile: async (filePath) => files.get(filePath)!,
    // Each user's own resume, so each request is told apart by its text.
    extractText: async (bytes) =>
      `${RESUME_TEXT}\nReference: ${
        Buffer.from(bytes)
          .toString("latin1")
          .match(/user-\d+/)![0]
      }`,
    markResumeFailed: async (id, reason) => void Object.assign(rows.get(id)!, { parse_status: "failed", parse_error: reason }),
    saveParsedProfile: async (id) => {
      Object.assign(rows.get(id)!, { parse_status: "ready" });
      doneAt.set(id, Date.now());
      return true;
    },
    deleteOlderResumes: async () => {},
    deleteResumeFile: async () => {},
  };

  const work = () => {
    while (handlers < PARSE_CONCURRENCY && queue.length > 0) {
      const data = queue.shift()!;
      handlers++;
      running.push(
        parseResume(queueParse, data, true, deps).finally(() => {
          handlers--;
          work();
        }),
      );
    }
  };
  const queueParse = async (data: ParseResumeData) => {
    queue.push(data);
    work();
  };
  const upload = (userId: string) =>
    uploadResume(queueParse, userId, new Uint8Array(Buffer.from(`%PDF-1.7\n${userId}`)), "Resume.pdf", store);
  const settled = async () => {
    while (running.length > 0) await running.shift();
  };
  return { rows, doneAt, upload, settled };
}

describe(`${USERS} people uploading at once`, () => {
  it("each waits for little more than their own parse, within the limits", async () => {
    assert.ok(PARSE_CONCURRENCY >= USERS && DEFAULT_GENERATE_MAX_IN_FLIGHT >= USERS && DEFAULT_GENERATE_REQUESTS_PER_MINUTE >= USERS);
    const gemini = slowGemini();
    const { rows, doneAt, upload, settled } = app();
    const quiet = console.log;
    console.log = () => {};
    const t0 = Date.now();
    try {
      const results = await Promise.all(Array.from({ length: USERS }, (_, i) => upload(`user-${i}`)));
      assert.ok(results.every((r) => r.ok));
      await settled();
    } finally {
      console.log = quiet;
    }

    assert.equal(rows.size, USERS);
    assert.ok([...rows.values()].every((r) => r.parse_status === "ready"));
    assert.equal(gemini.sentAt.length, USERS); // one request each
    const waits = [...doneAt.values()].map((at) => at - t0);
    console.log(
      `${USERS} uploads: slowest ready after ${Math.max(...waits)} ms (one parse ${PARSE_MS} ms), ${gemini.maxInFlight} in flight at most`,
    );
    // Nobody waited for anyone else's parse: at most about one parse beyond their own.
    assert.ok(Math.max(...waits) < 2 * PARSE_MS, `slowest ${Math.max(...waits)} ms`);
    assert.ok(gemini.maxInFlight <= DEFAULT_GENERATE_MAX_IN_FLIGHT);
    assert.ok(gemini.sentAt.length <= DEFAULT_GENERATE_REQUESTS_PER_MINUTE); // all inside one minute
    assert.equal(gemini.userOverlap, 0); // never two of one user's at once
  });

  it("never has more in flight than the line allows, serving the rest in turn", async () => {
    process.env.GEMINI_GENERATE_MAX_IN_FLIGHT = "20";
    const gemini = slowGemini();
    const { rows, doneAt, upload, settled } = app();
    const quiet = console.log;
    console.log = () => {};
    const t0 = Date.now();
    try {
      await Promise.all(Array.from({ length: USERS }, (_, i) => upload(`user-${i}`)));
      await settled();
    } finally {
      console.log = quiet;
    }
    assert.ok([...rows.values()].every((r) => r.parse_status === "ready"));
    assert.equal(gemini.maxInFlight, 20);
    // Three rounds of 20, 20 and 10: the last ready after about three parses, none starved.
    const slowest = Math.max(...[...doneAt.values()].map((at) => at - t0));
    assert.ok(slowest >= 3 * PARSE_MS && slowest < 4 * PARSE_MS, `slowest ${slowest} ms`);
  });
});
