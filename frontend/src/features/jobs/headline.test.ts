import { describe, expect, it } from "vitest";
import { headlineLines, headlineState } from "./headline";

const base = { ready: true, scoring: false, name: "Liam Nguyen", totalJobs: 12486, graded: 0, yours: 0 };

describe("headlineLines", () => {
  it("gives a visitor the four lines about the job market", () => {
    expect(headlineLines({ ...base, ready: false })).toEqual([
      "The best side of the job market",
      "Grad roles, ranked for you",
      "Internships worth your time",
      "Jobs straight from employers",
    ]);
  });

  it("counts the open jobs and the matches found while scoring", () => {
    expect(headlineLines({ ...base, scoring: true, graded: 1 })).toEqual([
      "Reading 12,486 jobs for you",
      "Matching each one to your profile",
      "Putting your best fits first",
      "1 match found so far",
    ]);
    expect(headlineLines({ ...base, scoring: true, graded: 1204 })[3]).toBe("1,204 matches found so far");
    expect(headlineLines({ ...base, scoring: true, totalJobs: null })[0]).toBe("Reading every open job for you");
    expect(headlineLines({ ...base, scoring: true })[3]).toBe("Finding your first matches");
  });

  it("greets a user by first name once their jobs are ranked, and does without it", () => {
    expect(headlineLines({ ...base, yours: 42 })).toEqual([
      "Liam, your jobs are ranked and ready",
      "42 jobs worth applying to",
      "New roles land every night",
    ]);
    expect(headlineLines({ ...base, name: "", yours: 1 })).toEqual([
      "Your jobs are ranked and ready",
      "1 job worth applying to",
      "New roles land every night",
    ]);
    expect(headlineLines({ ...base, yours: 0 })).toEqual(["Liam, your jobs are ranked and ready", "New roles land every night"]);
  });
});

describe("headlineState", () => {
  it("starts the headline again when scoring starts or stops, not when a count changes", () => {
    expect(headlineState({ ready: false, scoring: false })).toBe("visitor");
    expect(headlineState({ ready: true, scoring: true })).toBe("scoring");
    expect(headlineState({ ready: true, scoring: false })).toBe("ready");
  });
});
