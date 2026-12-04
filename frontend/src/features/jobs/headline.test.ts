import { describe, expect, it } from "vitest";
import { headlineLines, headlineState } from "./headline";

const base = { ready: true, scoring: false, totalJobs: 12486, graded: 0 };

describe("headlineLines", () => {
  it("gives a visitor four lines that end on their next role", () => {
    expect(headlineLines({ ...base, ready: false })).toEqual([
      "Straight from Aus employers",
      "The best side of the job market",
      "Shortlisted for you",
      "Your next role starts here",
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

  it("starts and ends on the shortlist being ready once scoring is done", () => {
    expect(headlineLines(base)).toEqual([
      "Your shortlist is ready",
      "Every Australian job",
      "Every Australian internship",
      "Jobs shortlisted for you",
      "Your shortlist is ready",
    ]);
  });
});

describe("headlineState", () => {
  it("starts the headline again when scoring starts or stops, not when a count changes", () => {
    expect(headlineState({ ready: false, scoring: false })).toBe("visitor");
    expect(headlineState({ ready: true, scoring: true })).toBe("scoring");
    expect(headlineState({ ready: true, scoring: false })).toBe("ready");
  });
});
