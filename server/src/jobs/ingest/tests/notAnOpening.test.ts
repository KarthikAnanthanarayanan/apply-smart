import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isNotAnOpeningTitle, saysApplicationsClosed } from "../notAnOpening.js";

describe("isNotAnOpeningTitle", () => {
  for (const title of [
    "Expressions of Interest - Graduate Software Developer 2027",
    "Expression of Interest (Blue Collar Electricians)",
    "Etax Accountants Talent Pool",
    "EOI - Captain - DARWIN",
    "2028 nbn Gradudate Program EOI",
    "Join Our Nursing & Clinic Support Talent Community",
    "JLL's Talent Network",
    "Join Our Talent Pipeline!",
    "Register Interest - Talent Pool",
    "Dream Job - General Application",
    "Future Opportunities - Australia",
    "CRA - Future Roles (Australia)",
    "Casual Academic Register – College of Nursing and Health Sciences",
    "Casual Professional Register - Information Technology",
    "Open Application - AU",
    "Speculative Applications - All Departments (Australia)",
    "Unsolicited Application",
    "Don't see what you are looking for?",
    "EVERGREEN - Diesel Fitters (Rostered)",
    "SHO or REGISTRARS (Evergreen)",
    "INTERNAL: Design Specialist",
    "Internal Referrals - General",
  ]) {
    it(`skips "${title}"`, () => assert.equal(isNotAnOpeningTitle(title), true));
  }

  for (const title of [
    "Registered Nurse - Casual Pool",
    "Talent Acquisition Partner",
    "Geoint Analyst",
    "Interest Rate Trader",
    "Electrician",
    "Internal Auditor",
    "Internal Sales",
    "Registrar - Emergency Medicine",
  ]) {
    it(`keeps "${title}"`, () => assert.equal(isNotAnOpeningTitle(title), false));
  }
});

describe("saysApplicationsClosed", () => {
  const html = (text: string) => ({ content: `&lt;p&gt;${text}&lt;/p&gt;` }); // Greenhouse, escaped once more

  it("finds an ad that says applications are closed or the role is filled", () => {
    assert.equal(
      saysApplicationsClosed(html("Please note, our formal applications for Graduate opportunities are currently closed.")),
      true,
    );
    assert.equal(saysApplicationsClosed({ descriptionPlain: "This position has been filled. Thanks to all who applied." }), true);
    assert.equal(saysApplicationsClosed({ description: "<p>We are no longer accepting applications.</p>" }), true);
  });

  it("keeps open ads that mention filling or not accepting something else", () => {
    assert.equal(saysApplicationsClosed(html("Applications will be evaluated until the position has been filled.")), false);
    assert.equal(
      saysApplicationsClosed({
        descriptionPlain:
          "This job posting represents an open, active vacancy. We are not currently accepting applications from third party application services.",
      }),
      false,
    );
    assert.equal(
      saysApplicationsClosed({ descriptionPlain: "Applications close 15 December. Applications are reviewed as they arrive." }),
      false,
    );
    assert.equal(saysApplicationsClosed(null), false);
  });
});

describe("saysApplicationsClosed with a closing date", () => {
  const now = Date.parse("2026-12-02T10:00:00Z");
  const ad = (text: string) => ({ descriptionPlain: text });

  for (const text of [
    "Applications close on Monday 12 October 2026. Please note that applicants will be expected to be available.",
    "Applications close: 30th November 2026",
    "Applications Close: 20 Nov 2026 or prior if ideal candidate selected",
    "Applications close: 28/09/2026, or prior if ideal candidate selected.",
    "Closing Date: Sunday 11:59pm, 29th November 2026",
    "Closing date: 11.59pm, 14 June 2026 (Sunday)",
    "We respond to all applicants who apply by the closing date.\nCLOSING DATE: 30 November 2026.",
    "Applications close end of day Friday 27th November, 2026.",
    "Applications close November 25, 2026.",
  ]) {
    it(`finds the passed date in "${text.slice(0, 60)}"`, () => assert.equal(saysApplicationsClosed(ad(text), now), true));
  }

  for (const text of [
    "Applications close Monday 1 December 2026.",
    "Applications close: 14 December 2026",
    "Applications close 15 December. Applications are reviewed as they arrive.",
    "Closing date: 31/02/2026",
    "Our team closes deals worth 12 November 2026 dollars.",
  ]) {
    it(`keeps "${text.slice(0, 60)}" open`, () => assert.equal(saysApplicationsClosed(ad(text), now), false));
  }
});
