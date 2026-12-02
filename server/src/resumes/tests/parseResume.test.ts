import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDeps, parseResume, unreadableFileReason } from "../parseResume.js";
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
