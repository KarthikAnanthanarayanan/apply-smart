import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ResumeProfile } from "../../resumes/profile.js";
import { commonWords, genericProblem, opening, resumeTerms, usedUpOpenings, varietyProblems, type FeedNotes } from "../noteVariety.js";

const RESUME: ResumeProfile = {
  summary: "Graduate nurse",
  city: "Geelong",
  state: "Victoria",
  level: "entry",
  years_experience: 1,
  suggested_roles: ["Registered Nurse"],
  skills: ["Medication administration", "Wound care"],
  experience: [{ title: "Personal Care Assistant", company: "Bupa Aged Care Geelong", start: "2023", end: null, highlights: [] }],
  education: ["Bachelor of Nursing, Deakin University (2025)"],
  projects: [],
};
const TERMS = resumeTerms(RESUME);

// One scoring key's entry, with an ad naming what that job asks for.
const entry = (key: string, score: number, matches: string[], checks: string[] = [], ad = `Registered Nurse\n${key} ward needs wound care`): FeedNotes =>
  ({ key, score, matches, checks, ad, fixed: false });

describe("resumeTerms", () => {
  it("takes employers, roles, skills and the parts of each qualification", () => {
    assert.ok(TERMS.includes("bupa aged care geelong"));
    assert.ok(TERMS.includes("wound care"));
    assert.ok(TERMS.includes("deakin university"));
  });
});

describe("genericProblem", () => {
  const common = new Set(["patient", "care", "nursing"]);
  it("passes a match naming their resume and something only this ad asks for", () => {
    assert.equal(genericProblem("Your wound care at Bupa Aged Care Geelong covers their palliative unit's dressings", "match", "Palliative unit dressings", TERMS, common), null);
  });

  it("names a match that points to nothing on their resume", () => {
    assert.match(genericProblem("You have strong patient assessment skills", "match", "patient assessment", TERMS, common) ?? "", /nothing from their resume/);
  });

  it("names a note that only uses words most of the feed's ads share", () => {
    assert.match(genericProblem("Your wound care covers their patient care", "match", "patient care nursing", TERMS, common) ?? "", /could be pasted onto any/);
  });

  it("passes a check naming a requirement from this ad", () => {
    assert.equal(genericProblem("They ask for a current NDIS Worker Screening Check, which your resume doesn't list", "check", "NDIS Worker Screening Check required", TERMS, common), null);
  });
});

describe("commonWords", () => {
  it("counts a word as common only when most of the feed's ads and more than three of them use it", () => {
    assert.deepEqual([...commonWords(["care home", "care ward", "care clinic", "care bus", "ward"])], ["care"]);
    assert.deepEqual([...commonWords(["care home", "care ward"])], []);
  });
});

describe("varietyProblems", () => {
  const note = "Your wound care at Bupa Aged Care Geelong covers the dressings their ward needs";

  it("lets a note appear on two scoring keys and holds it on the third, best scores keeping theirs", () => {
    const feed = [entry("k3", 70, [note]), entry("k1", 90, [note]), entry("k2", 80, [note])];
    const problems = varietyProblems(feed, TERMS);
    assert.deepEqual([...problems.keys()], ["k3"]);
    assert.match(problems.get("k3")!.get(note)!, /word for word on 2 other jobs/);
  });

  it("holds the third note that opens the same way", () => {
    const feed = ["k1", "k2", "k3"].map((key, i) => entry(key, 90 - i, [`Your wound care at Bupa Aged Care Geelong suits the ${key} ward`]));
    const problems = varietyProblems(feed, TERMS);
    assert.deepEqual([...problems.keys()], ["k3"]);
    assert.match([...problems.get("k3")!.values()][0]!, /opens the same way \("your wound care at…"\)/);
    assert.equal(opening("Your wound care at Bupa"), "your wound care at");
  });

  it("counts cached notes first and never names them", () => {
    const cached = (key: string) => ({ ...entry(key, 50, [note]), fixed: true });
    const problems = varietyProblems([cached("c1"), cached("c2"), cached("c3"), entry("new", 99, [note])], TERMS);
    assert.deepEqual([...problems.keys()], ["new"]);
  });

  it("names the same problems whatever order the feed comes in", () => {
    const feed = Array.from({ length: 8 }, (_, i) => entry(`k${i}`, 60 + (i % 3), [note, "You have strong skills"]));
    const a = varietyProblems(feed, TERMS);
    const b = varietyProblems([...feed].reverse(), TERMS);
    assert.deepEqual([...a].map(([k, v]) => [k, [...v]]).sort(), [...b].map(([k, v]) => [k, [...v]]).sort());
  });
});

describe("usedUpOpenings", () => {
  it("lists openings already on two scoring keys, leaving out the held notes", () => {
    const feed = ["k1", "k2", "k3"].map((key) => entry(key, 80, [`Your wound care at Bupa suits the ${key} ward`, `${key} wants dressings`]));
    const problems = varietyProblems(feed, TERMS);
    assert.deepEqual(usedUpOpenings(feed, problems), ["your wound care at"]);
  });
});
