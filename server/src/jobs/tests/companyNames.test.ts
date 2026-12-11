import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normaliseCompanyName, tidyName } from "../companyNames.js";

describe("tidyName", () => {
  it("takes the Workday host, and makes hyphens and underscores spaces, in title case", () => {
    assert.equal(tidyName("workday", "nvidia.wd5/NVIDIAExternalCareerSite"), "Nvidia");
    assert.equal(tidyName("workday", "heidelberg-materials.wd3/Hymix"), "Heidelberg Materials");
    assert.equal(tidyName("greenhouse", "fulton_hogan"), "Fulton Hogan");
    assert.equal(tidyName("lever", "wahed.com"), "Wahed.com");
  });
});

describe("normaliseCompanyName", () => {
  it("drops a legal form at the end", () => {
    for (const [name, want] of [
      ["Atlassian Pty Ltd", "Atlassian"],
      ["Atlassian Pty. Ltd.", "Atlassian"],
      ["ALDI Stores Pty Limited", "ALDI Stores"],
      ["Acme Proprietary Limited", "Acme"],
      ["Acme P/L", "Acme"],
      ["Telstra Limited", "Telstra"],
      ["Cleanaway Waste Management Ltd", "Cleanaway Waste Management"],
      ["Stripe, Inc.", "Stripe"],
      ["Canva Inc", "Canva"],
      ["Rokt LLC", "Rokt"],
      ["  Deloitte\n  Pty  Ltd ", "Deloitte"],
    ])
      assert.equal(normaliseCompanyName(name!), want, name);
  });

  it("drops a region in brackets or after a dash, and both together", () => {
    assert.equal(normaliseCompanyName("KPMG (Australia)"), "KPMG");
    assert.equal(normaliseCompanyName("Arup - Australia"), "Arup");
    assert.equal(normaliseCompanyName("Jacobs (ANZ)"), "Jacobs");
    assert.equal(normaliseCompanyName("Atlassian Pty Ltd (Australia)"), "Atlassian");
  });

  it("keeps Australia when it's a word of the name, and words that only look like a legal form", () => {
    for (const name of [
      "Tennis Australia",
      "Commonwealth Bank of Australia",
      "Bellroy Australia",
      "WWF-Australia",
      "Limitless Energy",
      "Appian Corporation",
      "Inc Magazine",
    ])
      assert.equal(normaliseCompanyName(name), name);
  });

  it("keeps a name of one word, whatever it is", () => {
    assert.equal(normaliseCompanyName("Limited"), "Limited");
  });
});
