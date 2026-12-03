import assert from "node:assert/strict";
import { mkdtempSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileCheckpoint } from "../checkpoint.js";

describe("fileCheckpoint", () => {
  it("reads back the employers this list finished, skipping another database's lines and a line cut short", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "checkpoint-")), "run.jsonl");
    const outcome = { role: { key: "acme|analyst|sydney" }, status: "skipped" } as never;
    fileCheckpoint(file, "list-local").save("acme", [outcome]);
    fileCheckpoint(file, "list-prod").save("globex", [outcome]);
    appendFileSync(file, '{"listId":"list-local","employer":"initech","outc');
    const checkpoint = fileCheckpoint(file, "list-local");
    assert.deepEqual(checkpoint.done("acme"), [outcome]);
    assert.equal(checkpoint.done("globex"), null);
    assert.equal(checkpoint.done("initech"), null);
  });
});
