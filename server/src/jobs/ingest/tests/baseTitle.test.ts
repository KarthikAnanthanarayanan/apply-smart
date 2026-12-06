import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { baseTitle } from "../baseTitle.js";

describe("baseTitle", () => {
  it("drops stage words", () => {
    assert.equal(baseTitle("graduate software engineer"), "software engineer");
    assert.equal(baseTitle("junior data analyst"), "data analyst");
    assert.equal(baseTitle("software engineering intern"), "software engineering");
    assert.equal(baseTitle("entry level accountant"), "accountant");
    assert.equal(baseTitle("apprentice electrician"), "electrician");
    assert.equal(baseTitle("trainee educator | armstrong creek"), "educator | armstrong creek");
  });

  it("drops seniority words", () => {
    assert.equal(baseTitle("senior software engineer - postgres engine"), "software engineer - postgres engine");
    assert.equal(baseTitle("lead data engineer"), "data engineer");
    assert.equal(baseTitle("principal partner engineer, anz"), "partner engineer, anz");
    assert.equal(baseTitle("leading hand electrician"), "electrician");
    assert.equal(baseTitle("head of finance"), "finance");
    assert.equal(baseTitle("registered nurse grade 2 - stroke"), "registered nurse - stroke");
    assert.equal(baseTitle("software engineer ii"), "software engineer");
  });

  it("drops a stage program and its year as a whole", () => {
    assert.equal(baseTitle("2027 graduate program - engineering"), "engineering");
    assert.equal(baseTitle("graduate civil engineer, rail & metro"), "civil engineer, rail & metro");
    assert.equal(baseTitle("software developer internship | application development"), "software developer | application development");
  });

  it("keeps words that only contain a stage word, and the same words meaning something else", () => {
    assert.equal(baseTitle("internal auditor"), "internal auditor");
    assert.equal(baseTitle("leadership coach"), "leadership coach");
    assert.equal(baseTitle("seniors lifestyle coordinator"), "seniors lifestyle coordinator");
    assert.equal(baseTitle("lead generation specialist"), "lead generation specialist");
    assert.equal(baseTitle("face to face lead generator"), "face to face lead generator");
  });

  it("keeps a title that is nothing but stage or seniority words whole", () => {
    assert.equal(baseTitle("graduate program"), "graduate program");
    assert.equal(baseTitle("team leader"), "team leader");
    assert.equal(baseTitle("senior"), "senior");
  });

  it("tidies what's left: no empty brackets or separators at either end", () => {
    assert.equal(baseTitle("accountant (graduate)"), "accountant");
    assert.equal(baseTitle("senior - marketing manager"), "marketing manager");
    assert.equal(baseTitle("nurse - graduate"), "nurse");
  });

  it("drops a joining word the seniority words started, and an alternative they made the same as the one before", () => {
    assert.equal(baseTitle("intermediate and senior guidewire developers"), "guidewire developers");
    assert.equal(baseTitle("finance manager/senior finance manager"), "finance manager");
    assert.equal(baseTitle("associate / senior associate, corporate"), "associate, corporate");
    assert.equal(baseTitle("assistant manager/manager - business advisory"), "assistant manager - business advisory");
  });

  it("is its own base", () => {
    for (const title of ["graduate software engineer", "senior - marketing manager", "2027 graduate program - engineering"])
      assert.equal(baseTitle(baseTitle(title)), baseTitle(title));
  });
});
