import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isIntermediary } from "../intermediaries.js";

describe("isIntermediary", () => {
  it("spots agencies by the words in their names", () => {
    for (const name of [
      "Pearl Recruitment Group",
      "Recruitly",
      "Optio6 Talent Partners",
      "Atlas Talents",
      "Atlas People",
      "Essential HR",
      "Symmetry Human Resources",
      "Acme Staffing",
      "Acme Labour Hire",
    ]) {
      assert.equal(isIntermediary(name), true, name);
    }
  });

  it("knows aggregators and agencies whose names don't say so, however they're spaced or cased", () => {
    for (const name of ["Jobgether", "Jobs for Humanity", "ApexFocusGroup", "EMPLOYEE MATTERS", "  Young Guns  Container Crew "]) {
      assert.equal(isIntermediary(name), true, name);
    }
  });

  it("leaves employers alone, including names that only contain an agency word", () => {
    for (const name of [
      "Commonwealth Bank of Australia",
      "Qube Research & Technologies",
      "Searchlight Cyber",
      "Mixpanel",
      "People's Choice Credit Union",
      "Peoplebank Health",
      "Holding Redlich",
      "Hrbek Engineering",
    ]) {
      assert.equal(isIntermediary(name), false, name);
    }
  });
});
