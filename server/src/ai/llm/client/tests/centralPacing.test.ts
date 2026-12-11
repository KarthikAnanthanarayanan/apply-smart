import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const SRC = path.resolve(import.meta.dirname, "../../../..");
const CLIENT = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "tests" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

describe("Gemini pacing", () => {
  it("is left to the Gemini client: no module that sends Gemini requests waits between them itself", () => {
    const pacedOwn = sourceFiles(SRC)
      .filter((file) => !file.startsWith(CLIENT))
      .filter((file) => {
        const text = readFileSync(file, "utf8");
        const sendsGemini = /from "[./]*(ai\/llm\/)?(client\/generate|structured)\.js"/.test(text);
        return sendsGemini && (/node:timers\/promises/.test(text) || /\bsetTimeout\(/.test(text));
      })
      .map((file) => path.relative(SRC, file));
    assert.deepEqual(pacedOwn, []);
  });
});
