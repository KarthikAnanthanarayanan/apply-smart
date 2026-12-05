import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ResumeRow } from "../../../../database/queries/resumes.js";
import { loadResumeStatus, PARSE_LOST } from "../resumes.js";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const parsing = (uploadedAt: string): ResumeRow => ({
  id: "r1",
  user_id: "u1",
  file_path: "u1/h.pdf",
  file_name: "Resume.pdf",
  file_hash: "h",
  uploaded_at: uploadedAt,
  parse_status: "parsing",
  parse_error: null,
});

describe("loadResumeStatus", () => {
  it("says a resume uploaded a few minutes ago is still parsing", async () => {
    const status = await loadResumeStatus("u1", NOW, async () => parsing("2026-12-01T11:50:00Z"));
    assert.deepEqual(status, { resumeId: "r1", status: "parsing", error: null, profile: null, fileName: "Resume.pdf" });
  });

  it("says one parsing for over an hour failed, so the page stops waiting and asks for it again", async () => {
    const status = await loadResumeStatus("u1", NOW, async () => parsing("2026-12-01T10:30:00Z"));
    assert.deepEqual(status, { resumeId: "r1", status: "failed", error: PARSE_LOST, profile: null, fileName: "Resume.pdf" });
  });
});
