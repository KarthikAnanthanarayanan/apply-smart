import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Education } from "../../resumes/profile.js";
import { candidateFacts, educationLine, experienceGrade, missingCredentials, personGrade, personStage } from "../factChecks.js";
import type { ProfileDetails } from "../profileText.js";

const DEC_2026 = new Date("2026-12-04T00:00:00Z");
const JUN_2026 = new Date("2026-06-04T00:00:00Z");
const details = (over: Partial<ProfileDetails> = {}): ProfileDetails => ({
  level: "entry",
  years_experience: null,
  summary: "",
  skills: [],
  experience: [],
  education: [],
  projects: [],
  ...over,
});
const study = (
  qualification: string,
  graduation_year: number | null,
  completed: boolean,
  institution: string | null = null,
): Education => ({
  qualification,
  institution,
  graduation_year,
  completed,
});

const NURSE = candidateFacts(
  details({
    summary: "Graduate nurse and Australian permanent resident.",
    skills: ["AHPRA registered", "Medication administration"],
    education: [study("Bachelor of Nursing", 2025, true, "Deakin University"), study("VCE", 2021, true, "Geelong High School")],
  }),
  DEC_2026,
);
const STUDENT = candidateFacts(
  details({
    summary: "Australian citizen studying computer science.",
    education: [study("Bachelor of Computer Science", 2027, false, "UNSW")],
  }),
  DEC_2026,
);
const ELECTRICIAN = candidateFacts(
  details({
    level: "senior",
    years_experience: 12,
    skills: ["A-Grade Electrical Licence (QLD)", "White Card", "Driver licence C class"],
    experience: [{ title: "Electrician", company: "Sparks Co", start: "2014-02", end: null, highlights: [] }],
  }),
  DEC_2026,
);

describe("candidateFacts", () => {
  it("reads credentials, the latest tertiary graduation year, years and stage", () => {
    assert.deepEqual([...NURSE.credentials], ["ahpra", "practising_certificate"]);
    assert.equal(NURSE.graduationYear, 2025);
    assert.equal(NURSE.stage, "graduated");
    assert.equal(STUDENT.graduationYear, 2027);
    assert.equal(STUDENT.stage, "final");
    assert.deepEqual([...ELECTRICIAN.credentials], ["electrical_licence", "white_card", "driver_licence"]);
    assert.equal(ELECTRICIAN.graduationYear, null);
    assert.equal(ELECTRICIAN.yearsExperience, 12);
  });

  it("counts a health practitioner's AHPRA registration as their practising certificate", () => {
    assert.ok(!missingCredentials(NURSE).includes("practising_certificate"));
    assert.ok(missingCredentials(STUDENT).includes("practising_certificate"));
  });
});

describe("missingCredentials", () => {
  it("lists only the capping credentials the profile doesn't show: no driver licence or checks", () => {
    const missing = missingCredentials(ELECTRICIAN);
    assert.ok(missing.includes("ahpra"));
    assert.ok(!missing.includes("electrical_licence"));
    for (const never of ["driver_licence", "police_check", "wwcc", "ndis_screening"]) assert.ok(!missing.includes(never));
  });
});

describe("personStage", () => {
  it("is final-year when a degree in progress ends this academic year, which turns over in November", () => {
    assert.equal(personStage([study("Bachelor of Science", 2026, false)], JUN_2026), "final");
    assert.equal(personStage([study("Bachelor of Science", 2027, false)], JUN_2026), "early");
    assert.equal(personStage([study("Bachelor of Science", 2027, false)], DEC_2026), "final");
    assert.equal(personStage([study("Bachelor of Science", null, false)], DEC_2026), "early");
  });

  it("is graduated with nothing in progress, school left out", () => {
    assert.equal(personStage([], DEC_2026), "graduated");
    assert.equal(personStage([study("Bachelor of Arts", 2024, true), study("HSC", 2027, false)], DEC_2026), "graduated");
  });

  it("goes by the soonest of several in progress", () => {
    assert.equal(personStage([study("Master of IT", 2029, false), study("Diploma of IT", 2026, false)], JUN_2026), "final");
  });

  it("doesn't make a student of an apprentice, a trainee, a short course or study beside a career", () => {
    assert.equal(personStage([study("Certificate III in Electrotechnology Electrician", 2028, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Certificate III in Early Childhood Education and Care", 2027, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Google Data Analytics Professional Certificate", 2027, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Higher School Certificate", 2027, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Victorian Certificate of Education", 2027, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Master of Data Science", 2028, false)], DEC_2026, "mid"), "graduated");
    assert.equal(personStage([study("Master of Data Science", 2028, false)], DEC_2026, "entry"), "early");
  });
});

describe("educationLine", () => {
  it("joins the parts, marking a year still to come as expected", () => {
    assert.equal(
      educationLine(study("Bachelor of Nursing", 2025, true, "Deakin University")),
      "Bachelor of Nursing, Deakin University (2025)",
    );
    assert.equal(
      educationLine(study("Bachelor of Computer Science", 2027, false, "UNSW")),
      "Bachelor of Computer Science, UNSW (expected 2027)",
    );
    assert.equal(educationLine(study("Certificate III in Carpentry", null, true)), "Certificate III in Carpentry");
  });
});

describe("personGrade", () => {
  it("splits entry by a year of experience", () => {
    assert.equal(experienceGrade("entry", null), 0);
    assert.equal(experienceGrade("entry", 0), 0);
    assert.equal(experienceGrade("entry", 2), 1);
    assert.equal(experienceGrade("mid", 4), 2);
    assert.equal(experienceGrade("senior", 9), 3);
  });

  it("raises a senior to lead or executive by the roles they want, and nobody else", () => {
    const senior = { level: "senior" as const, yearsExperience: 10 };
    assert.equal(personGrade(senior, ["senior software engineer"]), 3);
    assert.equal(personGrade(senior, ["team leader", "senior software engineer"]), 4);
    assert.equal(personGrade(senior, ["head of engineering", "team leader"]), 5);
    assert.equal(personGrade({ level: "mid", yearsExperience: 4 }, ["head of engineering"]), 2);
  });
});
