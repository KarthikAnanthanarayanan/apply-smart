import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ResumeRow } from "../../../../database/queries/resumes.js";
import type { ParseResumeData } from "../resumes.js";
import { uploadResume, type ResumeStore } from "../uploadResume.js";

const PDF = new Uint8Array(Buffer.from("%PDF-1.7\nresume"));

// One stored resume, in memory, as PostgREST answers: an update with no columns matches no row.
function fakeStore(row: ResumeRow) {
  const store: ResumeStore = {
    loadResume: async () => row,
    loadLatestResume: async () => row,
    createProfileIfMissing: async () => {},
    uploadResumeFile: async () => {},
    insertResume: async () => {},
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
    file_path: "u1/hash.pdf",
    file_hash: "hash",
    uploaded_at: "2026-12-01T00:00:00Z",
    parse_status: status,
    parse_error: status === "failed" ? "x" : null,
  });

  it("queues the latest resume's parse again when it's still parsing (its parse may have been lost)", async () => {
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, fakeStore(stored("parsing")));
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "parsing" });
    assert.deepEqual(queued, [{ userId: "u1", resumeId: "r1" }]);
  });

  it("parses a failed one again, timed from now so it isn't reported as a lost parse", async () => {
    const row = stored("failed");
    row.uploaded_at = "2026-01-01T00:00:00Z";
    const before = Date.now();
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, fakeStore(row));
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "parsing" });
    assert.equal(row.parse_status, "parsing");
    assert.ok(Date.parse(row.uploaded_at) >= before);
    assert.equal(queued.length, 1);
  });

  it("answers ready for the latest parsed one without parsing it again", async () => {
    const queued: ParseResumeData[] = [];
    const result = await uploadResume(async (data) => void queued.push(data), "u1", PDF, fakeStore(stored("ready")));
    assert.deepEqual(result, { ok: true, resumeId: "r1", status: "ready" });
    assert.equal(queued.length, 0);
  });
});
