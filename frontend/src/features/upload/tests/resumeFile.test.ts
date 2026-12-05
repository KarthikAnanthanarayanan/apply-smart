import { describe, expect, it } from "vitest";
import { fileProblem } from "../resumeFile";

describe("fileProblem", () => {
  it("accepts PDF and Word files up to 10 MB", () => {
    expect(fileProblem({ name: "resume.PDF", size: 1000 })).toBeNull();
    expect(fileProblem({ name: "resume.docx", size: 10 * 1024 * 1024 })).toBeNull();
    expect(fileProblem({ name: "resume.doc", size: 1 })).toBeNull();
  });

  it("names the problem with any other file", () => {
    expect(fileProblem({ name: "resume.txt", size: 10 })).toBe("That file isn’t a PDF or Word document.");
    expect(fileProblem({ name: "resume.pdf", size: 10 * 1024 * 1024 + 1 })).toBe("That file is over 10 MB. Try a smaller PDF.");
  });
});
