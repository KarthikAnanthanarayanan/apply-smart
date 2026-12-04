import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { blockers, candidateFacts, checkFacts } from "../factChecks.js";
import type { ProfileDetails } from "../profileText.js";

const DEC_2026 = new Date("2026-12-04T00:00:00Z");
const details = (over: Partial<ProfileDetails> = {}): ProfileDetails => ({
  level: "entry",
  summary: "",
  skills: [],
  experience: [],
  education: [],
  projects: [],
  ...over,
});

const NURSE = candidateFacts(
  details({
    summary: "Graduate nurse and Australian permanent resident.",
    skills: ["AHPRA registered", "Medication administration"],
    education: ["Bachelor of Nursing, Deakin University (2025)", "VCE, Geelong High School (2021)"],
  }),
);
const STUDENT = candidateFacts(
  details({ summary: "Australian citizen studying computer science.", education: ["Bachelor of Computer Science, UNSW (expected 2027)"] }),
);
const ELECTRICIAN = candidateFacts(
  details({
    level: "senior",
    skills: ["A-Grade Electrical Licence (QLD)", "White Card", "Driver licence C class"],
    experience: [{ title: "Electrician", company: "Sparks Co", start: "2014", end: null, highlights: [] }],
  }),
);

describe("candidateFacts", () => {
  it("reads credentials, the latest tertiary graduation year and citizenship", () => {
    assert.deepEqual([...NURSE.credentials], ["ahpra"]);
    assert.equal(NURSE.graduationYear, 2025);
    assert.equal(NURSE.citizenship, "permanent_resident");
    assert.equal(STUDENT.graduationYear, 2027);
    assert.equal(STUDENT.citizenship, "citizen");
    assert.deepEqual([...ELECTRICIAN.credentials], ["electrical_licence", "white_card", "driver_licence"]);
    assert.equal(ELECTRICIAN.citizenship, null);
    assert.equal(ELECTRICIAN.graduationYear, null);
  });
});

describe("checkFacts", () => {
  it("blocks on a credential the profile doesn't show, capping all but a driver licence", () => {
    const check = checkFacts({ credentials: ["ahpra", "driver_licence", "police_check"] }, STUDENT, DEC_2026);
    assert.deepEqual(check.unmet, [
      { kind: "credential", blocker: "Needs AHPRA registration", caps: true },
      { kind: "credential", blocker: "Needs a driver licence", caps: false },
    ]);
    assert.deepEqual(checkFacts({ credentials: ["ahpra"] }, NURSE, DEC_2026).unmet, []);
  });

  it("caps a graduation window only when the profile's year is outside it", () => {
    assert.deepEqual(checkFacts({ graduation: { from: 2024, to: 2025 } }, NURSE, DEC_2026).unmet, []);
    assert.deepEqual(checkFacts({ graduation: { from: 2024, to: 2025 } }, STUDENT, DEC_2026).unmet, [
      { kind: "graduation", blocker: "For 2024–2025 graduates", caps: true },
    ]);
    assert.deepEqual(checkFacts({ graduation: { recentYears: 2 } }, ELECTRICIAN, DEC_2026).unmet, [
      { kind: "graduation", blocker: "For recent graduates", caps: false },
    ]);
  });

  it("counts a student finishing next year as in their final or penultimate year", () => {
    assert.deepEqual(checkFacts({ graduation: { penultimate: true } }, STUDENT, DEC_2026).unmet, []);
    assert.deepEqual(checkFacts({ graduation: { finalYear: true } }, STUDENT, DEC_2026).unmet, []);
    assert.deepEqual(checkFacts({ graduation: { penultimate: true, finalYear: true } }, NURSE, DEC_2026).unmet, [
      { kind: "graduation", blocker: "For penultimate or final-year students", caps: true },
    ]);
    assert.equal(checkFacts({ graduation: { finalYear: true, recentYears: 2 } }, NURSE, DEC_2026).unmet.length, 0);
  });

  it("caps citizenship only when the profile says they're not a citizen", () => {
    assert.deepEqual(checkFacts({ citizenship: "citizen" }, NURSE, DEC_2026).unmet, [
      { kind: "citizenship", blocker: "Australian citizens only", caps: true },
    ]);
    assert.deepEqual(checkFacts({ citizenship: "citizen_or_pr" }, NURSE, DEC_2026).unmet, []);
    assert.deepEqual(checkFacts({ citizenship: "citizen_or_pr" }, ELECTRICIAN, DEC_2026).unmet, [
      { kind: "citizenship", blocker: "Australian citizens or permanent residents only", caps: false },
    ]);
  });

  it("places the job's seniority against the profile's level", () => {
    assert.equal(checkFacts({ seniority: "graduate" }, STUDENT).level, "fits");
    assert.equal(checkFacts({ seniority: "entry" }, STUDENT).level, "fits");
    assert.equal(checkFacts({ seniority: "mid" }, STUDENT).level, 2);
    assert.equal(checkFacts({ seniority: "lead" }, ELECTRICIAN).level, 1);
    assert.equal(checkFacts({ seniority: "mid" }, ELECTRICIAN).level, "below");
    assert.equal(checkFacts({}, ELECTRICIAN).level, null);
  });
});

describe("blockers", () => {
  it("shows at most two, window first, then citizenship, then credentials", () => {
    const check = checkFacts(
      { credentials: ["white_card"], citizenship: "citizen", graduation: { from: 2025, to: 2025 } },
      candidateFacts(details()),
      DEC_2026,
    );
    assert.deepEqual(blockers(check), ["For 2025 graduates", "Australian citizens only"]);
    assert.deepEqual(blockers(checkFacts({ seniority: "exec" }, STUDENT)), []);
  });
});
