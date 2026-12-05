import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyNameFor, normaliseCompanyName, renamedTo, tidyName } from "../companyNames.js";

const withName = { ok: true as const, jobs: [], companyName: "Fulton Hogan" };
const withoutName = { ok: true as const, jobs: [] };
const failed = { ok: false as const, reason: "board not found (404)", status: 404 };

describe("companyNameFor", () => {
  const board = { job_board: "workday" as const, company_board_id: "fultonhogan.wd3/Fultonhogan" };

  it("uses the board's own name first", () => {
    assert.equal(companyNameFor(board, withName), "Fulton Hogan");
  });

  it("without a legal form or a bracketed region", () => {
    assert.equal(companyNameFor(board, { ...withName, companyName: "Fulton Hogan Pty Ltd" }), "Fulton Hogan");
  });

  it("then the tidied board id", () => {
    assert.equal(companyNameFor(board, withoutName), "Fultonhogan");
    assert.equal(companyNameFor(board, failed), "Fultonhogan");
  });
});

describe("tidyName", () => {
  it("takes the Workday host, and makes hyphens and underscores spaces, in title case", () => {
    assert.equal(tidyName("workday", "nvidia.wd5/NVIDIAExternalCareerSite"), "Nvidia");
    assert.equal(tidyName("workday", "heidelberg-materials.wd3/Hymix"), "Heidelberg Materials");
    assert.equal(tidyName("greenhouse", "fulton_hogan"), "Fulton Hogan");
    assert.equal(tidyName("lever", "wahed.com"), "Wahed.com");
  });
});

describe("renamedTo", () => {
  const company = { job_board: "greenhouse" as const, company_board_id: "bellroy", name: "bellroy" };
  const bellroy = { ...withName, companyName: "Bellroy" };

  it("replaces a placeholder name, the board id or its tidied form, with the board's name", () => {
    assert.equal(renamedTo(company, bellroy), "Bellroy");
    const workday = { job_board: "workday" as const, company_board_id: "heinz.wd1/KraftHeinz_Careers" };
    assert.equal(renamedTo({ ...workday, name: "Heinz" }, { ...withName, companyName: "Kraft Heinz" }), "Kraft Heinz");
    assert.equal(
      renamedTo({ ...workday, name: "heinz.wd1/KraftHeinz_Careers" }, { ...withName, companyName: "Kraft Heinz" }),
      "Kraft Heinz",
    );
  });

  it("leaves a name that's been set properly, whatever the board now says", () => {
    const corrected = { job_board: "workday" as const, company_board_id: "ghr.wd1/lateral-apac", name: "Bank of America" };
    assert.equal(renamedTo(corrected, { ...withName, companyName: "Lateral" }), null);
    assert.equal(renamedTo({ ...company, name: "Bellroy Australia" }, bellroy), null);
  });

  it("drops a legal form or bracketed region from any name, the board's or one already set", () => {
    assert.equal(renamedTo({ ...company, name: "Cleanaway Waste Management Ltd" }, withoutName), "Cleanaway Waste Management");
    assert.equal(renamedTo(company, { ...withName, companyName: "Bellroy Pty. Ltd." }), "Bellroy");
    assert.equal(renamedTo({ ...company, name: "Bellroy" }, { ...withName, companyName: "Bellroy Pty Ltd" }), null);
  });

  it("keeps a placeholder when the board gives no name", () => {
    assert.equal(renamedTo(company, withoutName), null);
    assert.equal(renamedTo(company, failed), null);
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
