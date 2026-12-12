import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { cleanAd, headingSide, MAX_AD_CHARS, MIN_AD_CHARS, paragraphKey, repeatedParagraphs } from "../adSections.js";

// Real ads as their boards sent them, one each from Workday, JobAdder, Greenhouse and BambooHR.
const ADS = JSON.parse(readFileSync(new URL("./fixtures/ads.json", import.meta.url), "utf8")) as {
  board: string;
  title: string;
  raw: unknown;
}[];
const ad = (board: string) => cleanAd(ADS.find((a) => a.board === board)!.raw) ?? "";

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

// A paragraph of about 120 characters about the subject.
const para = (subject: string) => `${subject}: ${"this sentence is here to make the paragraph long enough to count. ".repeat(2).trim()}`;
const plain = (...lines: string[]) => ({ descriptionPlain: lines.join("\n") });

describe("cleanAd on real ads", () => {
  for (const { board } of ADS)
    it(`keeps a ${board} ad's vital parts, within the limit`, () => {
      const text = ad(board);
      assert.ok(text.length >= MIN_AD_CHARS && text.length <= MAX_AD_CHARS, `${text.length}`);
    });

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
    // Its "About You" heading goes: the next line, "To be successful in this role, you will have:", is a heading too.
    assert.ok(inOrder(text, ["About the Opportunity", "To be successful in this role", "Certificate III in Veterinary Nursing"]), text);
    assert.doesNotMatch(text, /Why Join Apiam|Apply Now|cover letter/);
  });

  it("keeps a JobAdder ad's duties and what it takes to succeed", () => {
    const text = ad("jobadder");
    assert.ok(inOrder(text, ["Job Duties:", "Electrical fault finding", "How can I be successful for either role?"]), text);
    assert.doesNotMatch(text, /Hit "Apply"|resume3@/);
  });
});

describe("cleanAd", () => {
  it("keeps the sections about the role, its responsibilities, requirements, qualifications, skills, experience and the applicant", () => {
    const sections = ["About the role", "Responsibilities", "Requirements", "Qualifications", "Skills", "Experience", "About you"];
    const text = cleanAd(plain(...sections.flatMap((heading) => [heading, para(heading)])));
    assert.ok(text);
    for (const heading of sections) assert.ok(text.includes(`${heading}\n${para(heading)}`), heading);
  });

  it("removes the sections about the company, benefits, perks, values, culture, equal opportunity and how to apply", () => {
    const boilerplate = ["About us", "Benefits", "Perks", "Our values", "Our culture", "Equal opportunity", "How to apply"];
    const text = cleanAd(
      plain(
        "About the role",
        para("Duties"),
        "Requirements",
        para("Needs"),
        para("More needs"),
        ...boilerplate.flatMap((heading) => [heading, para(heading)]),
      ),
    );
    assert.ok(text);
    for (const heading of boilerplate) assert.ok(!text.includes(para(heading)), heading);
    assert.equal(text, ["About the role", para("Duties"), "Requirements", para("Needs"), para("More needs")].join("\n"));
  });

  it("removes equal opportunity, salary packaging and how-to-apply sentences wherever they are", () => {
    const text = cleanAd(
      plain(
        "Responsibilities",
        para("Duties"),
        "We are an equal opportunity employer and welcome everyone.",
        "Access to salary packaging of up to $15,900 a year.",
        para("More duties"),
        "Requirements",
        para("Needs"),
        "Click apply now to submit your application.",
      ),
    );
    assert.equal(text, ["Responsibilities", para("Duties"), para("More duties"), "Requirements", para("Needs")].join("\n"));
  });

  it("removes paragraphs the company repeats in other ads", () => {
    const repeated = new Set([paragraphKey(para("Our mission"))]);
    const raw = plain("About the role", para("Our mission"), para("Duties"), "About you", para("Needs"), para("More needs"));
    assert.equal(cleanAd(raw, repeated), ["About the role", para("Duties"), "About you", para("Needs"), para("More needs")].join("\n"));
  });

  it("under 300 characters of vital parts, keeps the whole ad without boilerplate or repeated paragraphs", () => {
    const repeated = new Set([paragraphKey(para("Same everywhere"))]);
    // Unheaded paragraphs: none of it is a vital section.
    const raw = plain(para("Intro"), para("Work"), para("Shifts"), para("Same everywhere"), "Benefits", para("Free lunch"));
    assert.equal(cleanAd(raw, repeated), [para("Intro"), para("Work"), para("Shifts")].join("\n"));
  });

  it("keeps the repeated paragraphs when the ad without them is under 300 characters", () => {
    const repeated = new Set([paragraphKey(para("Template duties")), paragraphKey(para("Template needs"))]);
    const raw = plain(para("Intro"), para("Template duties"), para("Template needs"), "How to apply", para("Send a CV"));
    assert.equal(cleanAd(raw, repeated), [para("Intro"), para("Template duties"), para("Template needs")].join("\n"));
  });

  it("is null when the ad without boilerplate is still under 300 characters: the job has no ad", () => {
    assert.equal(cleanAd(plain("About the role", para("Duties"), "About us", para("Us"), para("More of us"))), null);
    assert.equal(cleanAd(plain("Barista wanted.")), null);
    assert.equal(cleanAd({}), null);
    assert.equal(cleanAd(null), null);
  });

  it("keeps an ad of exactly 300 characters and drops one of 299", () => {
    assert.equal(cleanAd(plain("x".repeat(MIN_AD_CHARS)))?.length, MIN_AD_CHARS);
    assert.equal(cleanAd(plain("x".repeat(MIN_AD_CHARS - 1))), null);
  });

  it("cuts a long ad at its last whole line within 6,000 characters", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `${i}: ${"word ".repeat(10).trim()}`);
    const text = cleanAd(plain("Responsibilities", ...lines))!;
    assert.ok(text.length <= MAX_AD_CHARS, `${text.length}`);
    assert.ok(text.endsWith("\n…"));
    const kept = text.split("\n").slice(1, -1);
    assert.deepEqual(kept, lines.slice(0, kept.length));
  });

  it("drops a heading left with nothing under it", () => {
    const text = cleanAd(plain("About the role", "Responsibilities", para("Duties"), para("More"), para("And more")));
    assert.equal(text, ["Responsibilities", para("Duties"), para("More"), para("And more")].join("\n"));
  });

  it("reads a Lever ad's lists as their own sections, a list with an unknown heading as the job's", () => {
    const raw = {
      descriptionPlain: `Who we are\n${para("Company")}`,
      lists: [
        { text: "What you'll do", content: `<li>${para("Duty")}</li>` },
        { text: "Tools", content: `<li>${para("Tool")}</li>` },
        { text: "Benefits", content: `<li>${para("Perk")}</li>` },
      ],
      additionalPlain: "We are an equal opportunity employer.",
    };
    assert.equal(cleanAd(raw), ["What you'll do", `- ${para("Duty")}`, "Tools", `- ${para("Tool")}`].join("\n"));
  });
});

function companyAd(own: string) {
  return plain("About us", para("Mission"), "The role", para(own));
}

describe("repeatedParagraphs", () => {
  it("finds the paragraphs in 3 or more of a company's ads, not counting an ad listed twice or headings", () => {
    const twice = repeatedParagraphs([companyAd("A"), companyAd("B"), companyAd("B")]);
    assert.equal(twice.size, 0);
    const three = repeatedParagraphs([companyAd("A"), companyAd("B"), companyAd("C")]);
    assert.deepEqual([...three], [paragraphKey(para("Mission"))]);
  });

  it("compares paragraphs by their words, whatever their case or punctuation", () => {
    const found = repeatedParagraphs([plain("Join our team!"), plain("join our team"), plain("JOIN OUR TEAM.")]);
    assert.deepEqual([...found], ["join our team"]);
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
    for (const heading of ["About Us", "Benefits", "How to apply", "Why join us?", "Equal Opportunity Employer", "Our values"])
      assert.equal(headingSide(heading), "boilerplate", heading);
  });

  it("never reads a sentence or a list item as a heading", () => {
    assert.equal(headingSide("About the role we are hiring for this year."), null);
    assert.equal(headingSide("- Requirements"), null);
  });
});
