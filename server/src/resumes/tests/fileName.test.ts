import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanFileName, fileNameOf, resumeFilePath } from "../fileName.js";

describe("cleanFileName", () => {
  it("keeps the name without its folder, on one line and at most 255 characters", () => {
    assert.equal(cleanFileName("/tmp/My  Resume.pdf"), "My Resume.pdf");
    assert.equal(cleanFileName("a\u0000b.pdf"), "a b.pdf");
    assert.equal(cleanFileName("x".repeat(300))!.length, 255);
    assert.equal(cleanFileName("  "), null);
    assert.equal(cleanFileName(null), null);
  });
});

describe("resumeFilePath and fileNameOf", () => {
  it("store a file under the name it was uploaded under, which reads back from the path", () => {
    for (const name of [
      "Jo Citizen Resume (2).pdf",
      "Résumé – Zoë O'Brien.docx",
      "简历.pdf",
      "cv=final+v2#3?.pdf",
      "a~b[1]{2}^\"<>|`:*%.pdf",
      "emoji 🎓.pdf",
    ]) {
      const path = resumeFilePath("u1", name, "pdf");
      assert.match(path, /^u1\/[A-Za-z0-9 ._()!'&@,;$=-]+$/, path); // only characters Storage takes in a key
      assert.equal(fileNameOf(path), name);
    }
    assert.equal(resumeFilePath("u1", "Résumé.pdf", "pdf"), "u1/R=C3=A9sum=C3=A9.pdf");
  });

  it("keeps a key's last part to 255 characters, cutting only between characters", () => {
    const long = resumeFilePath("u1", "é".repeat(100), "pdf");
    assert.equal(long, `u1/${"=C3=A9".repeat(42)}`);
    assert.equal(fileNameOf(long), "é".repeat(42));
    assert.equal(resumeFilePath("u1", "x".repeat(255), "pdf"), `u1/${"x".repeat(255)}`);
  });

  it("names a file without a usable name resume, and reads a path without a name as none", () => {
    assert.equal(resumeFilePath("u1", null, "docx"), "u1/resume.docx");
    assert.equal(resumeFilePath("u1", "C:\\folder\\", "pdf"), "u1/resume.pdf");
    assert.equal(resumeFilePath("u1", "..", "pdf"), "u1/resume.pdf");
    assert.equal(fileNameOf("u1/"), null);
  });
});
