import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bannedWordList,
  checkProblem,
  closestAcceptable,
  isCompleteSentence,
  MET_REQUIREMENT,
  missesRequiredExperience,
  noteProblem,
  withoutLabel,
} from "../noteRules.js";

describe("noteProblem", () => {
  for (const note of [
    "Your Canva dashboard aligns with their need for interns",
    "Your React work is aligned with their stack",
    "Aligning your Python skills to their data team",
    "Your skills align well with the role",
    "Your testing work is in alignment with their QA focus",
    "You could leverage your Xero experience",
    "Your leveraging of Power BI suits them",
    "A robust background in Go",
    "Your passion for nursing shows",
    "A dynamic team needs your skills",
    "Your proven track record in sales",
    "This is an excellent opportunity for you",
    "You're well suited to their ward",
    "You're perfectly suited to this role",
    "It's a great fit for your audit work",
    "This is perfect for your skills",
  ]) {
    it(`flags the banned word in "${note}"`, () => assert.match(noteProblem(note) ?? "", /banned word/));
  }

  for (const note of [
    "Check if you have experience with Streamlit, as they list it as preferred",
    "Confirm your licence covers Victoria",
    "They want you to research their product and explain how you can help",
    "They ask you to do your research and explain how you can help, so tailor your cover letter",
    "It's a 12-month contract, so check if you're comfortable with that duration",
    "Be ready to discuss your experience leading others",
    "Do you have a Working with Children Check?",
    "Highlight your placements in your application",
    "This is an expression of interest, so you should confirm if roles are open",
  ]) {
    it(`flags the question or advice in "${note}"`, () => assert.match(noteProblem(note) ?? "", /advice/));
  }

  for (const note of [
    "They list Streamlit as preferred, and it isn't on your resume",
    "They need a Working with Children Check, which isn't on your resume",
    "Your AS/NZS 3000 testing at Stowe Australia covers their compliance work",
    "It's a 12-month fixed-term contract",
    "They ask for 3+ years of Kubernetes, which isn't on your resume",
    "Your line-up of design work covers their brief",
  ]) {
    it(`accepts "${note}"`, () => assert.equal(noteProblem(note), null));
  }
});

describe("withoutLabel", () => {
  it("strips a label before or after the note", () => {
    assert.equal(withoutLabel("Eligibility: you finish in 2027"), "You finish in 2027");
    assert.equal(withoutLabel("You finish in 2027 (eligibility)"), "You finish in 2027");
    assert.equal(withoutLabel("Requirement - a C class licence, which you have"), "A C class licence, which you have");
    assert.equal(withoutLabel("Your eligibility for their intake is clear"), "Your eligibility for their intake is clear");
  });
});

describe("bannedWordList", () => {
  it("names every form for the prompt", () => {
    assert.match(bannedWordList(), /"align" \("aligns", "aligned", "aligning", "alignment"\)/);
    assert.match(bannedWordList(), /"leverage" \("leverages", "leveraged", "leveraging"\)/);
  });
});

describe("noteProblem: topics notes never raise", () => {
  it("names location, travel, rosters, work rights and security clearance", () => {
    for (const note of [
      "They require you to be based in Perth Metro",
      "They mention occasional travel to remote sites",
      "The role is FIFO on an 8:6 swing",
      "They need Australian citizenship and an NV1 clearance",
      "It's a rostered position across weekends",
      "Relocating to Darwin is part of the offer",
    ])
      assert.match(noteProblem(note) ?? "", /a topic notes never raise/, note);
  });

  it("allows police checks, working with children checks and NDIS worker screening", () => {
    for (const note of [
      "They require a current National Police Check, which isn't on your resume",
      "A Working with Children Check is required, and your resume doesn't list one",
      "They ask for NDIS Worker Screening clearance, which your resume doesn't mention",
    ])
      assert.equal(noteProblem(note), null, note);
  });
});

describe("closestAcceptable", () => {
  it("swaps banned words for plain ones", () => {
    assert.equal(closestAcceptable("Your TaskFlow project aligns with their React stack"), "Your TaskFlow project fits their React stack");
    assert.equal(closestAcceptable("You've leveraged Xero for robust month-end close"), "You've used Xero for solid month-end close");
  });

  it("takes out the sentence or clause that raises a banned topic, keeping the rest", () => {
    assert.equal(
      closestAcceptable("Your wound care at Barwon Health covers their acute ward needs. The role is based in Geelong."),
      "Your wound care at Barwon Health covers their acute ward needs.",
    );
    assert.equal(
      closestAcceptable("They need an A-grade licence for switchboard work, and you'd need to relocate to Perth"),
      "They need an A-grade licence for switchboard work",
    );
  });

  it("prefers a rewrite that cleans up, then the original", () => {
    assert.equal(closestAcceptable("Relocating to Perth", "They want Go, and you have Python"), "They want Go, and you have Python");
    assert.equal(closestAcceptable("They want Go for their payments API", "anything"), "They want Go for their payments API");
  });

  it("never returns nothing, keeping the original with plain words when none cleans up", () => {
    assert.equal(closestAcceptable("Check if you have Streamlit experience"), "Check if you have Streamlit experience");
    assert.equal(closestAcceptable("Relocating to Perth", "Check if your licence aligns with theirs"), "Check if your licence fits theirs");
  });

  it("never keeps a clause from the middle of a sentence, falling back to the original", () => {
    const original = "They require you to be based in Perth, which is not stated in your details.";
    assert.equal(closestAcceptable(original), original);
  });

  it("never keeps a sentence cut off before its main clause, falling back to the original", () => {
    const original =
      "They list EWP and Working at Heights as highly regarded, and while you have these, the role involves travel to regional sites";
    assert.equal(closestAcceptable(original), original);
  });

  it("drops a trailing clause only when the start left is a complete sentence", () => {
    assert.equal(
      closestAcceptable("Your QLD Electrical Licence covers their licence requirement for commercial sites; FIFO rosters apply"),
      "Your QLD Electrical Licence covers their licence requirement for commercial sites",
    );
  });
});

describe("isCompleteSentence", () => {
  for (const note of [
    "Which is not stated in your details.",
    "Which is not mentioned in your resume.",
    "They list EWP and Working at Heights as highly regarded, and while you have these",
    "They list leadership acumen as desirable, and while you have experience as a Leading Hand",
    "And your resume shows Revit",
    "While you have Civil 3D on your resume",
    "They want 12d Model, and",
    "Your DRAINS modelling covers their stormwater work (for the",
    "They want Go for their",
    "Too short",
  ]) {
    it(`rejects "${note}"`, () => {
      assert.equal(isCompleteSentence(note), false);
      assert.match(noteProblem(note) ?? "", /complete sentence/);
    });
  }

  for (const note of [
    "They require 2+ years of experience operating production systems, which you do not have",
    "Your clinical placement at University Hospital Geelong involved multidisciplinary teams, the setting they work in",
    "Your C and Python skills cover the game engine tasks they need help with",
    "While you have Civil 3D on your resume, they ask for 12d Model on their road designs",
    "12 months of acute ward experience is what they ask for, and your placements total 10 weeks.",
    'They list "Revit" as desirable, and your resume shows AutoCAD (not Revit)',
  ]) {
    it(`accepts "${note}"`, () => assert.equal(isCompleteSentence(note), true));
  }
});

describe("checkProblem", () => {
  for (const check of [
    "They require a QLD electrical licence, which you have",
    "They require a minimum of 5 years' experience in electrical maintenance, and your resume shows 8 years of experience",
    "They prefer 1-2 years of nursing experience in aged care, and you have one year",
    "They list EWP and Working at Heights tickets, and you already hold both",
    "They require a minimum of 12 months' experience in an acute care setting, and you have one year of experience.",
    "They want 6 months of customer service, and you have 2 years",
    "They require 5 years of experience in electrical maintenance, and your eight years of work at Stowe Australia exceeds this requirement.",
    "They ask for a current driver licence, and your resume shows one, which meets the requirement",
  ]) {
    it(`flags "${check}" as a requirement they meet`, () => assert.equal(checkProblem(check), MET_REQUIREMENT));
  }

  for (const check of [
    "They require a WA Electrical Licence, and your resume shows a QLD Electrical Licence.",
    "They require 2+ years of nursing practice, and you have one year",
    "They want 3 years of Go, and you have 1",
    "They require 18 months in an acute ward, and you have one year of experience",
    "They ask for 2 years in theatre nursing, and you have 6 months",
    "They require 2+ years of experience operating production systems, which you do not have",
    "Revit is listed as desirable for their documentation work, and your resume shows AutoCAD but not Revit",
    "They require 3 years of SAP experience, and your two years of Xero work doesn't meet this requirement",
    "They require 5 years of maintenance work, and your 2 years at Sparkright is commercial wiring",
    "This job description is empty, so it is impossible to determine if you meet the requirements.",
  ]) {
    it(`accepts the gap "${check}"`, () => assert.equal(checkProblem(check), null));
  }

  it("flags a penultimate-or-final-year check only for a student in that year", () => {
    const check = "They require you to be in your penultimate or final year of study, and your degree finishes in 2027";
    assert.equal(checkProblem(check, false, true), MET_REQUIREMENT);
    assert.equal(checkProblem(check), null);
  });

  it("flags a check Gemini labelled as met, and a note's own problems first", () => {
    assert.equal(checkProblem("Their sites need a QLD licence, and your resume lists one", true), MET_REQUIREMENT);
    assert.match(checkProblem("Which is not stated in your details.", true) ?? "", /complete sentence/);
  });
});

describe("missesRequiredExperience", () => {
  for (const check of [
    "They require about 1 year of experience in an SRE or infrastructure role, and your Canva internship is your only industry experience.",
    "They ask for 1-5 years of post-graduate experience, and you are a recent graduate with only internship experience.",
    "They require 3 years of post-trade maintenance experience in manufacturing, and your resume shows commercial and industrial experience.",
    "A minimum of 2 years' clinical nursing practice is required, and your resume shows clinical placements only.",
  ]) {
    it(`caps "${check}"`, () => assert.equal(missesRequiredExperience(check), true));
  }

  for (const check of [
    "They require 5 years of experience in electrical maintenance, and your eight years of work exceeds this requirement.",
    "They prefer 2 years of React, and your resume shows one internship",
    "They require a QLD electrical licence, and your resume shows a NSW licence",
    "Senior Platform Engineer means 6+ years running production systems, and your resume shows one internship",
    "They require students in the penultimate or final year of a 3-4 year degree, and your degree finishes in 2028",
    "The internship requires you to be in the final 2 years of study, and your resume shows your degree ends in 2027",
    "They need at least 3 years of a full-time bachelor's degree completed, and your resume shows two",
  ]) {
    it(`doesn't cap "${check}"`, () => assert.equal(missesRequiredExperience(check), false));
  }

  it("caps a missing requirement even when the check is held back only for its wording", () => {
    const check = "They require 3 years of experience leveraging Kubernetes, and your resume shows one internship.";
    assert.notEqual(checkProblem(check), null);
    assert.equal(missesRequiredExperience(check), true);
  });

  it("still caps 2 years of university-level research experience they lack", () => {
    assert.equal(
      missesRequiredExperience("They require 2 years of university-level research experience, and your resume shows one project"),
      true,
    );
  });
});

describe("checkProblem: year-of-study rules", () => {
  for (const check of [
    "It's for students in their second-last year, and your degree finishes in 2028",
    "Applicants must be in the final two years of their degree, and you finish in 2027",
    "They want penultimate-year students, and your degree finishes in 2028",
  ]) {
    it(`treats "${check}" as met only for a student in that year`, () => {
      assert.equal(checkProblem(check, false, true), MET_REQUIREMENT);
      assert.equal(checkProblem(check), null);
    });
  }
});
