import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ResumeRow } from "../../../../database/queries/resumes.js";
import type { ParseResumeData } from "../resumes.js";
import { cleanFileName, DAILY_LIMIT, DAILY_PARSES, uploadResume, type ResumeStore } from "../uploadResume.js";

const PDF = new Uint8Array(Buffer.from("%PDF-1.7\nresume"));

// One stored resume, in memory, as PostgREST answers: an update with no columns matches no row.
function fakeStore(row: ResumeRow) {
  const store: ResumeStore = {
    claimResumeParse: async () => true,
    loadResume: async () => row,
    loadLatestResume: async () => row,
    createProfileIfMissing: async () => {},
    uploadResumeFile: async () => {},
    insertResume: async () => {},
    removeResumeFiles: async () => {},
    updateResume: async (_id, update) => {
      if (Object.keys(update).length === 0) return null;
      Object.assign(row, update);
      return row.uploaded_at;
    },
    deleteOlderResumes: async () => {},
  };
  return store;
}

describe("uploadResume of a file already uploaded", () => {
  const stored = (status: ResumeRow["parse_status"]): ResumeRow => ({
    id: "r1",
    user_id: "u1",
    file_path: status === "ready" ? null : "u1/hash.pdf",
    file_name: "Resume.pdf",
    file_hash: "hash",
    uploaded_at: "2026-12-01T00:00:00Z",
    parse_status: status,
    parse_error: status === "failed" ? "x" : null,
  });

  it("queues the latest resume's parse again when it's still parsing (its parse may have been lost)", async () => {
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, null, fakeStore(stored("parsing")));
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "parsing" });
    assert.deepEqual(queued, [{ userId: "u1", resumeId: "r1" }]);
  });

  it("parses a failed one again, timed from now so it isn't reported as a lost parse", async () => {
    const row = stored("failed");
    row.uploaded_at = "2026-01-01T00:00:00Z";
    const before = Date.now();
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, null, fakeStore(row));
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "parsing" });
    assert.equal(row.parse_status, "parsing");
    assert.ok(Date.parse(row.uploaded_at) >= before);
    // A re-parse: its Gemini request waits behind first uploads.
    assert.deepEqual(queued, [{ userId: "u1", resumeId: "r1", reparse: true }]);
  });

  it("stores the file again, as deleting an older resume may have removed it from under its row", async () => {
    const stored_: string[] = [];
    const row = { ...stored("failed"), file_path: null };
    const store = fakeStore(row);
    store.uploadResumeFile = async (path) => void stored_.push(path);
    await uploadResume(async () => {}, "u1", PDF, null, store);
    assert.equal(stored_.length, 1);
    assert.match(stored_[0]!, /^u1\/[0-9a-f]{64}\.pdf$/);
    assert.equal(row.file_path, stored_[0]);
  });

  it("takes a parse for a failed one parsed again, and refuses once the day's are used up", async () => {
    const store = fakeStore(stored("failed"));
    const claims: number[] = [];
    store.claimResumeParse = async (_userId, limit) => {
      claims.push(limit);
      return false;
    };
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, null, store);
    assert.deepEqual(result, { ok: false, reason: DAILY_LIMIT });
    assert.deepEqual(claims, [DAILY_PARSES]);
    assert.equal(queued.length, 0);
  });

  it("takes no parse and stores no file for an older parsed one uploaded again", async () => {
    const row = stored("ready");
    const store = fakeStore(row);
    store.loadLatestResume = async () => ({ ...row, id: "newer" });
    store.claimResumeParse = async () => assert.fail("no parse is taken");
    store.uploadResumeFile = async () => assert.fail("no file is stored");
    const result = await uploadResume(async () => assert.fail("nothing is queued"), "u1", PDF, null, store);
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "ready" });
  });

  it("answers ready for the latest parsed one without parsing it again", async () => {
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, null, fakeStore(stored("ready")));
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "ready" });
    assert.equal(queued.length, 0);
  });
});

describe("uploadResume racing the account's deletion", () => {
  it("removes the file it stored when the account is gone before its row can be saved", async () => {
    const removed: string[][] = [];
    const store = fakeStore({} as ResumeRow);
    store.loadResume = async () => null;
    store.insertResume = async () => {
      throw new Error("Could not save resume: violates foreign key constraint");
    };
    store.removeResumeFiles = async (paths) => void removed.push(paths);
    await assert.rejects(
      uploadResume(async () => {}, "u1", PDF, null, store),
      /foreign key/,
    );
    assert.equal(removed.length, 1);
    assert.match(removed[0]![0]!, /^u1\/[0-9a-f]{64}\.pdf$/);
  });

  it("keeps the file after a passing error, which a concurrent upload of the same file may be about to point at", async () => {
    const removed: string[][] = [];
    const store = fakeStore({} as ResumeRow);
    store.loadResume = async () => null;
    store.insertResume = async () => {
      throw new Error("Could not save resume: fetch failed");
    };
    store.removeResumeFiles = async (paths) => void removed.push(paths);
    await assert.rejects(
      uploadResume(async () => {}, "u1", PDF, null, store),
      /fetch failed/,
    );
    assert.deepEqual(removed, []);
  });

  it("keeps the file when another upload of it saved its row", async () => {
    const removed: string[][] = [];
    let lookups = 0;
    const row = {
      id: "r1",
      user_id: "u1",
      file_path: "p",
      file_hash: "h",
      uploaded_at: "",
      parse_status: "parsing",
      parse_error: null,
    } as ResumeRow;
    const store = fakeStore(row);
    store.loadResume = async () => (lookups++ === 0 ? null : row);
    store.insertResume = async () => {
      throw new Error("violates foreign key constraint");
    };
    store.removeResumeFiles = async (paths) => void removed.push(paths);
    await assert.rejects(
      uploadResume(async () => {}, "u1", PDF, null, store),
      /foreign key/,
    );
    assert.deepEqual(removed, []);
  });
});

describe("uploadResume of a new file", () => {
  it("refuses a sixth new file in a day without storing it, and keeps the name of one it takes", async () => {
    const inserted: { hash: string; name: string | null }[] = [];
    const stored_: string[] = [];
    let left = 1;
    const store: ResumeStore = {
      ...fakeStore({} as ResumeRow),
      loadResume: async (match) => {
        const saved = "file_hash" in match && inserted.find((row) => row.hash === match.file_hash);
        if (!saved) return null;
        const row = { id: "r2", user_id: "u1", file_path: "p", file_name: saved.name, file_hash: saved.hash, uploaded_at: "" };
        return { ...row, parse_status: "parsing", parse_error: null };
      },
      claimResumeParse: async () => left-- > 0,
      uploadResumeFile: async (path) => void stored_.push(path),
      insertResume: async (_user, _path, hash, name) => void inserted.push({ hash, name }),
    };
    const first = await uploadResume(async () => {}, "u1", PDF, "C:\\Users\\jo\\Jo Citizen\tResume.pdf", store);
    assert.deepEqual(first, { ok: true, resumeId: "r2", status: "parsing" });
    assert.deepEqual(
      inserted.map((row) => row.name),
      ["Jo Citizen Resume.pdf"],
    );
    const second = await uploadResume(async () => {}, "u1", new Uint8Array(Buffer.from("%PDF-1.7\nanother")), "b.pdf", store);
    assert.deepEqual(second, { ok: false, reason: DAILY_LIMIT });
    assert.equal(stored_.length, 1, "the refused file isn't stored");
  });
});

describe("cleanFileName", () => {
  it("keeps the name without its folder, on one line and at most 255 characters", () => {
    assert.equal(cleanFileName("/tmp/My  Resume.pdf"), "My Resume.pdf");
    assert.equal(cleanFileName("a\u0000b.pdf"), "a b.pdf");
    assert.equal(cleanFileName("x".repeat(300))!.length, 255);
    assert.equal(cleanFileName("  "), null);
    assert.equal(cleanFileName(null), null);
  });
});
