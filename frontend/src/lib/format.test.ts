import { describe, expect, it } from "vitest";
import { datesText, fileProblem, initialsOf, levelLabel, ringOffset, sameRoles, thousandsPlus } from "./format";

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

describe("text helpers", () => {
  it("rounds big counts down to a thousands-plus figure", () => {
    expect(thousandsPlus(14774)).toBe("14,000+");
    expect(thousandsPlus(999)).toBe("999");
  });

  it("takes up to two initials, or the fallback", () => {
    expect(initialsOf("jack o'brien smith", "Me")).toBe("JO");
    expect(initialsOf("  ", "Me")).toBe("Me");
    expect(initialsOf(null, "You")).toBe("You");
  });

  it("labels levels and dates", () => {
    expect(levelLabel("entry")).toBe("Entry");
    expect(datesText("2021", null)).toBe("2021 – present");
    expect(datesText(null, null)).toBe("");
  });

  it("turns a score into the ring's dash offset", () => {
    expect(ringOffset(100)).toBe("0");
    expect(ringOffset(0)).toBe("188.5");
  });

  it("compares role lists ignoring case, order, spaces and repeats", () => {
    expect(sameRoles(["Electrician ", "leading hand"], ["Leading Hand", "electrician", "Electrician"])).toBe(true);
    expect(sameRoles(["Electrician"], ["Electrician", "Foreman"])).toBe(false);
  });
});
