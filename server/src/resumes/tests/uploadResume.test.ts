import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import type { ResumeRow } from "../../../../database/queries/resumes.js";
import type { ParseResumeData } from "../resumes.js";
import { DAILY_LIMIT, DAILY_PARSES, uploadResume, type ResumeStore } from "../uploadResume.js";

const PDF = new Uint8Array(Buffer.from("%PDF-1.7\nresume"));
const PDF_HASH = createHash("sha256").update(PDF).digest("hex");

// One user's resumes, in memory, as PostgREST answers: an update with no columns matches no row. addResume counts every
// row as uploaded today.
function fakeStore(rows: ResumeRow[] = []) {
  const stored: string[] = [];
  const limits: number[] = [];
  const store: ResumeStore = {
    loadUploads: async (userId, fileHash) => rows.filter((r) => r.user_id === userId && r.file_hash === fileHash).reverse(),
    loadLatestResume: async () => rows.at(-1) ?? null,
    createProfileIfMissing: async () => {},
    addResume: async (userId, filePath, fileHash, limit) => {
      limits.push(limit);
      if (rows.length >= limit) return null;
      const row: ResumeRow = {
        id: `r${rows.length + 1}`,
        user_id: userId,
        file_path: filePath,
        file_hash: fileHash,
        uploaded_at: new Date().toISOString(),
        parse_status: "parsing",
      };
      rows.push(row);
      return { row, added: true };
    },
    deleteResume: async (id) =>
      void rows.splice(
        rows.findIndex((r) => r.id === id),
        1,
      ),
    uploadResumeFile: async (path) => void stored.push(path),
    updateResume: async (id, update) => {
      const row = rows.find((r) => r.id === id);
      if (!row || Object.keys(update).length === 0) return null;
      Object.assign(row, update);
      return row.uploaded_at;
    },
    deleteOlderResumes: async () => {},
  };
  return { store, rows, stored, limits };
}

describe("uploadResume of a file already uploaded", () => {
  const stored = (status: ResumeRow["parse_status"], hash = PDF_HASH): ResumeRow => ({
    id: "r1",
    user_id: "u1",
    file_path: "u1/Resume.pdf",
    file_hash: hash,
    uploaded_at: "2026-12-01T00:00:00Z",
    parse_status: status,
  });

  it("queues the latest resume's parse again when it's still parsing (its parse may have been lost), storing its file again", async () => {
    const { store, stored: files } = fakeStore([stored("parsing")]);
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, "Other name.pdf", store);
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "parsing" });
    assert.deepEqual(queued, [{ userId: "u1", resumeId: "r1" }]);
    assert.deepEqual(files, ["u1/Resume.pdf"], "under the name it was first uploaded under");
  });

  it("adds a failed one as a new upload, which counts towards the day's and is parsed as a re-parse", async () => {
    const { store, rows, limits } = fakeStore([stored("failed")]);
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, "Resume.pdf", store);
    assert.deepEqual(result, { ok: true, resumeId: "r2", status: "parsing" });
    assert.deepEqual(
      rows.map((r) => [r.id, r.parse_status]),
      [
        ["r1", "failed"],
        ["r2", "parsing"],
      ],
    );
    assert.deepEqual(limits, [DAILY_PARSES]);
    // A re-parse: its Gemini request waits behind first uploads.
    assert.deepEqual(queued, [{ userId: "u1", resumeId: "r2", reparse: true }]);
  });

  it("refuses a failed one uploaded again once the day's uploads are used up", async () => {
    const others = Array.from({ length: DAILY_PARSES - 1 }, (_, i) => ({ ...stored("ready", `h${i}`), id: `old${i}` }));
    const { store, stored: files } = fakeStore([...others, stored("failed")]);
    const result = await uploadResume(async () => assert.fail("nothing is queued"), "u1", PDF, "Resume.pdf", store);
    assert.deepEqual(result, { ok: false, reason: DAILY_LIMIT });
    assert.deepEqual(files, [], "the refused file isn't stored");
  });

  it("adds no row and stores no file for an older parsed one uploaded again", async () => {
    const row = stored("ready");
    const { store } = fakeStore([row, { ...stored("parsing", "newer"), id: "newer" }]);
    store.addResume = async () => assert.fail("no upload is added");
    store.uploadResumeFile = async () => assert.fail("no file is stored");
    const result = await uploadResume(async () => assert.fail("nothing is queued"), "u1", PDF, null, store);
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "ready" });
  });

  it("answers ready for the latest parsed one without parsing it again", async () => {
    const queued: ParseResumeData[] = [];
    const { store } = fakeStore([stored("ready")]);
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, null, store);
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "ready" });
    assert.equal(queued.length, 0);
  });
});

describe("uploadResume of a new file", () => {
  it("stores it under the name it was uploaded under, and refuses one past the day's uploads without storing it", async () => {
    const { store, rows, stored } = fakeStore();
    const first = await uploadResume(async () => {}, "u1", PDF, "C:\\Users\\jo\\Jo Citizen\tRésumé.pdf", store);
    assert.deepEqual(first, { ok: true, resumeId: "r1", status: "parsing" });
    assert.deepEqual(stored, ["u1/Jo Citizen R=C3=A9sum=C3=A9.pdf"]);
    for (let i = 1; i < DAILY_PARSES; i++) {
      assert.equal((await uploadResume(async () => {}, "u1", new Uint8Array(Buffer.from(`%PDF-1.7\n${i}`)), `${i}.pdf`, store)).ok, true);
    }
    const sixth = await uploadResume(async () => {}, "u1", new Uint8Array(Buffer.from("%PDF-1.7\nanother")), "b.pdf", store);
    assert.deepEqual(sixth, { ok: false, reason: DAILY_LIMIT });
    assert.equal(stored.length, DAILY_PARSES, "the refused file isn't stored");
    assert.equal(rows.length, DAILY_PARSES);
  });

  it("names a file uploaded without a name resume, with its type's extension", async () => {
    const { store, stored } = fakeStore();
    await uploadResume(async () => {}, "u1", PDF, null, store);
    assert.deepEqual(stored, ["u1/resume.pdf"]);
  });

  it("takes its row away when the file can't be stored, so it isn't an upload", async () => {
    const { store, rows } = fakeStore();
    store.uploadResumeFile = async () => {
      throw new Error("Could not store resume: storage is down");
    };
    await assert.rejects(
      uploadResume(async () => assert.fail("nothing is queued"), "u1", PDF, "a.pdf", store),
      /storage is down/,
    );
    assert.deepEqual(rows, []);
  });

  it("keeps the row another upload of the same file made, when its own copy can't be stored", async () => {
    const { store, rows } = fakeStore();
    const other: ResumeRow = {
      id: "r1",
      user_id: "u1",
      file_path: "u1/a.pdf",
      file_hash: "h",
      uploaded_at: "",
      parse_status: "parsing",
    };
    rows.push(other);
    store.addResume = async () => ({ row: other, added: false });
    store.uploadResumeFile = async () => {
      throw new Error("Could not store resume: fetch failed");
    };
    await assert.rejects(
      uploadResume(async () => {}, "u1", PDF, "a.pdf", store),
      /fetch failed/,
    );
    assert.deepEqual(rows, [other]);
  });
});
