import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readJobFacts } from "../../jobs/ingest/jobFacts.js";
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
  it("reads credentials and the latest tertiary graduation year", () => {
    assert.deepEqual([...NURSE.credentials], ["ahpra"]);
    assert.equal(NURSE.graduationYear, 2025);
    assert.equal(STUDENT.graduationYear, 2027);
    assert.deepEqual([...ELECTRICIAN.credentials], ["electrical_licence", "white_card", "driver_licence"]);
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

  it("never blocks on or caps citizenship, even a job saved with it for a profile on a visa", () => {
    const onVisa = candidateFacts(details({ summary: "Graduate on a 485 visa with full working rights." }));
    for (const citizenship of ["citizen", "citizen_or_pr"])
      assert.deepEqual(checkFacts(readJobFacts({ citizenship }), onVisa, DEC_2026).unmet, []);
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
  it("shows at most two, window first, then credentials", () => {
    const check = checkFacts(
      { credentials: ["white_card", "police_check"], graduation: { from: 2025, to: 2025 } },
      candidateFacts(details()),
      DEC_2026,
    );
    assert.deepEqual(blockers(check), ["For 2025 graduates", "Needs a White Card"]);
    assert.deepEqual(blockers(checkFacts({ seniority: "exec" }, STUDENT)), []);
  });
});
