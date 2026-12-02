import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bannedWordList, closestAcceptable, noteProblem, withoutLabel } from "../noteRules.js";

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

  it("never returns nothing, keeping the first candidate with plain words when none cleans up", () => {
    assert.equal(closestAcceptable("Check if you have Streamlit experience"), "Check if you have Streamlit experience");
  });
});
