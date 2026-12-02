import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { headingSide, pickSides, scoringDescription } from "../adSections.js";

// Real ads as their boards sent them, one each from Workday, JobAdder, Greenhouse and BambooHR.
const ADS = JSON.parse(readFileSync(new URL("./fixtures/ads.json", import.meta.url), "utf8")) as {
  board: string;
  title: string;
  raw: unknown;
}[];
const ad = (board: string) => scoringDescription(ADS.find((a) => a.board === board)!.raw);

// True when every part appears in the text, in the order given.
function inOrder(text: string, parts: string[]): boolean {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

describe("scoringDescription on real ads", () => {
  for (const { board } of ADS)
    it(`keeps a ${board} ad within the limit`, () => assert.ok(ad(board).length <= 1_500, `${ad(board).length}`));

  it("keeps a Workday ad's duties and its requirements, in order, without the employer's pitch", () => {
    const text = ad("workday");
    assert.ok(
      inOrder(text, [
        "Assess residents and develop, implement and review individual care plans",
        "What’s required:",
        "Current registration as a Registered Nurse with AHPRA",
        "NDIS Worker Screening Check clearance",
      ]),
      text,
    );
    assert.doesNotMatch(text, /Why Anglicare Sydney|Application Close Date/);
  });

  it("keeps a Greenhouse ad's work and what they want brought, without who they are, perks or the diversity statement", () => {
    const text = ad("greenhouse");
    assert.ok(inOrder(text, ["WHAT YOU'LL DO", "WHAT YOU'LL BRING", "You will bring:"]), text);
    assert.doesNotMatch(text, /WHO WE ARE|DIVERSITY STATEMENT|barista|Gym membership/);
  });

  it("keeps a BambooHR ad's opportunity and requirements, without why to join or how to apply", () => {
    const text = ad("bamboohr");
    assert.ok(inOrder(text, ["About the Opportunity", "About You", "Certificate III in Veterinary Nursing"]), text);
    assert.doesNotMatch(text, /Why Join Apiam|Apply Now|cover letter/);
  });

  it("keeps a JobAdder ad's duties and what it takes to succeed", () => {
    const text = ad("jobadder");
    assert.ok(inOrder(text, ["Job Duties:", "Electrical fault finding", "How can I be successful for either role?"]), text);
    assert.doesNotMatch(text, /Hit "Apply"|resume3@/);
  });
});

describe("pickSides", () => {
  const lines = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix} line ${i} ${"x".repeat(40)}`);

  it("splits the limit evenly when both sides are long, keeping each side's first lines", () => {
    const text = ["Opening line", "Responsibilities", ...lines("duty", 40), "Requirements", ...lines("need", 40)].join("\n");
    const out = pickSides(text, 1_000);
    const duties = out.split("\n").filter((l) => l.startsWith("duty")).length;
    const needs = out.split("\n").filter((l) => l.startsWith("need")).length;
    assert.ok(out.length <= 1_000);
    assert.ok(Math.abs(duties - needs) <= 1, `${duties} duties, ${needs} needs`);
    assert.match(out, /duty line 0 .*\n[\s\S]*Requirements\nneed line 0 /);
  });

  it("gives the space a short side doesn't use to the other side", () => {
    const text = ["Responsibilities", ...lines("duty", 40), "Requirements", "- A current driver's licence"].join("\n");
    const out = pickSides(text, 1_000);
    assert.match(out, /A current driver's licence/);
    assert.ok(out.split("\n").filter((l) => l.startsWith("duty")).length > 15);
  });

  it("fills space left over with the opening, kept in its place before the sections", () => {
    const text = ["We build bridges.", "About the role", "You will design culverts.", "About you", "- A civil engineering degree"].join(
      "\n",
    );
    assert.equal(pickSides(text, 1_000), text);
  });

  it("drops boilerplate sections and EEO lines first", () => {
    const text = [
      "About Us",
      "We are a great company.",
      "The Role",
      "Design drainage.",
      "We are an equal opportunity employer and welcome everyone.",
      "Benefits",
      "Free lunch.",
      "Requirements",
      "- 12d Model",
      "How to apply",
      "Send your CV.",
    ].join("\n");
    assert.equal(pickSides(text, 1_000), "The Role\nDesign drainage.\nRequirements\n- 12d Model");
  });

  it("keeps an ad with no headings to its opening, cut to the limit", () => {
    const text = lines("para", 50).join("\n");
    const out = pickSides(text, 500);
    assert.ok(out.length <= 500);
    assert.ok(out.startsWith("para line 0 "));
  });

  it("returns a short ad unchanged", () => {
    assert.equal(pickSides("Just one line about the job.", 1_000), "Just one line about the job.");
  });
});

describe("headingSide", () => {
  it("reads common headings for what the job involves and requires", () => {
    for (const heading of ["About the role", "Key Responsibilities:", "What you'll do", "Your day", "Tech stack", "The team"])
      assert.equal(headingSide(heading), "involves", heading);
    for (const heading of [
      "Requirements",
      "About you",
      "Essential",
      "Desirable:",
      "Qualifications",
      "Skills and experience",
      "What you’ll need",
      "Who you are",
      "Eligibility",
    ])
      assert.equal(headingSide(heading), "requires", heading);
    for (const heading of ["About Us", "Benefits", "How to apply", "Why join us?", "Equal Opportunity Employer"])
      assert.equal(headingSide(heading), "boilerplate", heading);
  });

  it("never reads a sentence or a list item as a heading", () => {
    assert.equal(headingSide("About the role we are hiring for this year."), null);
    assert.equal(headingSide("- Requirements"), null);
  });
});
