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
  ]) {
    it(`skips "${title}"`, () => assert.equal(isNotAnOpeningTitle(title), true));
  }

  for (const title of ["Registered Nurse - Casual Pool", "Talent Acquisition Partner", "Geoint Analyst", "Interest Rate Trader", "Electrician"]) {
    it(`keeps "${title}"`, () => assert.equal(isNotAnOpeningTitle(title), false));
  }
});

describe("saysApplicationsClosed", () => {
  const html = (text: string) => ({ content: `&lt;p&gt;${text}&lt;/p&gt;` }); // Greenhouse, escaped once more

  it("finds an ad that says applications are closed or the role is filled", () => {
    assert.equal(saysApplicationsClosed(html("Please note, our formal applications for Graduate opportunities are currently closed.")), true);
    assert.equal(saysApplicationsClosed({ descriptionPlain: "This position has been filled. Thanks to all who applied." }), true);
    assert.equal(saysApplicationsClosed({ description: "<p>We are no longer accepting applications.</p>" }), true);
  });

  it("keeps open ads that mention filling or not accepting something else", () => {
    assert.equal(saysApplicationsClosed(html("Applications will be evaluated until the position has been filled.")), false);
    assert.equal(
      saysApplicationsClosed({ descriptionPlain: "This job posting represents an open, active vacancy. We are not currently accepting applications from third party application services." }),
      false,
    );
    assert.equal(saysApplicationsClosed({ descriptionPlain: "Applications close 15 December. Applications are reviewed as they arrive." }), false);
    assert.equal(saysApplicationsClosed(null), false);
  });
});
