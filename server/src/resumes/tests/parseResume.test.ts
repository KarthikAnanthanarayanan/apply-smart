import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { unreadableFileReason } from "../parseResume.js";

describe("unreadableFileReason", () => {
  it("tells the user the reader's own reasons", () => {
    assert.equal(unreadableFileReason(new Error("it needed too much memory")), "The file couldn't be read: it needed too much memory");
    assert.equal(unreadableFileReason(new Error("The file is too large to read.")), "The file couldn't be read: The file is too large to read.");
    assert.equal(unreadableFileReason(new Error("reading it took longer than 30s")), "The file couldn't be read: reading it took longer than 30s");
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
