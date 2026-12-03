import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  employerKey,
  isEmployer,
  nameSimilarity,
  nameSlugs,
  nameVariants,
  NAME_MATCH,
  placesAgree,
  titleSimilarity,
  TITLE_MATCH,
} from "../fuzzy.js";

describe("titleSimilarity", () => {
  it("scores the same role written differently at or above TITLE_MATCH", () => {
    for (const [a, b] of [
      ["Graduate Software Engineer", "Software Engineering Graduate"],
      ["Software Engineer Intern", "Software Engineering Internship"],
      ["2027 Technology Graduate Program", "Technology Graduate Program 2027"],
      ["Grad Analyst", "Graduate Analyst"],
      ["Summer Intern - Data Science", "Data Science Summer Internship"],
    ])
      assert.ok(titleSimilarity(a!, b!) >= TITLE_MATCH, `${a} ~ ${b}: ${titleSimilarity(a!, b!)}`);
  });

  it("scores different roles below TITLE_MATCH", () => {
    for (const [a, b] of [
      ["Marketing Intern", "Finance Intern"],
      ["Graduate Software Engineer", "Graduate Accountant"],
      ["Data Analyst Intern", "Senior Data Engineer"],
      ["Graduate Program", "Graduate Program Manager - Talent Acquisition"],
    ])
      assert.ok(titleSimilarity(a!, b!) < TITLE_MATCH, `${a} ~ ${b}: ${titleSimilarity(a!, b!)}`);
  });

  it("lets a title that only adds words match, but not two that each name something else", () => {
    for (const [a, b] of [
      ["Youremr Analyst", "Integration Analyst - YourEMR"],
      ["Logistics Administrator", "Quality Logistics Administrator"],
      ["Organisation Development Graduate", "Organization Development Graduate"],
      ["Registered Nurse - Oncology And Medical Unit", "Title: Registered Nurse - Oncology and Medical Unit"],
    ])
      assert.ok(titleSimilarity(a!, b!) >= TITLE_MATCH, `${a} ~ ${b}: ${titleSimilarity(a!, b!)}`);
    for (const [a, b] of [
      ["Trade Counter Assistant - Balcatta", "Trade Counter Assistant - Malaga"],
      ["Forward-deployed Engineer, Ai Gateway (apj)", "Forward Deployed Engineer,  AI Adoption Acceleration (APJ)"],
      ["Graduate Nurse - Sydney", "Graduate Nurse - Melbourne"],
    ])
      assert.ok(titleSimilarity(a!, b!) < TITLE_MATCH, `${a} ~ ${b}: ${titleSimilarity(a!, b!)}`);
  });

  it("is 0 when the titles name different years", () => {
    assert.equal(titleSimilarity("2026 Graduate Program", "2027 Graduate Program"), 0);
  });

  it("is 0 for an empty title", () => {
    assert.equal(titleSimilarity("", "Analyst"), 0);
    assert.equal(titleSimilarity("the and", "Analyst"), 0);
  });
});

describe("nameSimilarity", () => {
  it("treats legal forms, country words and case as the same employer", () => {
    assert.equal(nameSimilarity("ALDI STORES LIMITED", "Aldi Stores"), 1);
    assert.equal(nameSimilarity("Deloitte Australia", "Deloitte"), 1);
    assert.ok(nameSimilarity("Westpac", "Westpac Banking Corporation") >= NAME_MATCH);
  });

  it("keeps different employers apart", () => {
    assert.ok(nameSimilarity("Apple", "Applied Materials") < NAME_MATCH);
    assert.ok(nameSimilarity("ANZ", "AMP") < NAME_MATCH);
    assert.ok(nameSimilarity("Rio Tinto", "Tinto Labs") < NAME_MATCH);
    assert.equal(nameSimilarity("Pty Ltd", "Pty Ltd"), 0);
  });
});

describe("employerKey and nameSlugs", () => {
  it("gives the slugs a board or site might use", () => {
    assert.equal(employerKey("The Kraft Heinz Company Australia"), "kraft heinz");
    assert.deepEqual(nameSlugs("Kraft Heinz"), ["kraftheinz", "kraft-heinz", "kraft_heinz", "kraft", "kh"]);
    assert.deepEqual(nameSlugs("Pty Ltd"), []);
  });
});

describe("placesAgree", () => {
  it("lets a suburb or a missing state through, but not another state", () => {
    assert.ok(placesAgree({ city: "Barangaroo", state: "New South Wales" }, { city: "Sydney", state: "New South Wales" }));
    assert.ok(placesAgree({ city: null, state: null }, { city: "Perth", state: "Western Australia" }));
    assert.ok(placesAgree({ city: "Sydney", state: "New South Wales" }, { city: null, state: null }));
    assert.ok(!placesAgree({ city: "Sydney", state: "New South Wales" }, { city: "Perth", state: "Western Australia" }));
  });
});

describe("nameVariants and isEmployer", () => {
  it("splits a brand from its group, and alternatives, but never names an agency", () => {
    assert.deepEqual(nameVariants("OPSM (EssilorLuxottica Group)"), ["OPSM (EssilorLuxottica Group)", "OPSM", "EssilorLuxottica Group"]);
    assert.deepEqual(nameVariants("Tencent/Lightspeed Studios"), ["Tencent/Lightspeed Studios", "Tencent", "Lightspeed Studios"]);
    assert.deepEqual(nameVariants("Acme (via Hays Recruitment)"), ["Acme (via Hays Recruitment)", "Acme"]);
    assert.ok(isEmployer("GlaxoSmithKline", "GSK (GlaxoSmithKline)"));
    assert.ok(isEmployer("Essilor Luxottica SA", "EssilorLuxottica SA") || isEmployer("EssilorLuxottica", "EssilorLuxottica SA"));
    assert.ok(!isEmployer("Hays", "Acme (via Hays)"));
  });
});
