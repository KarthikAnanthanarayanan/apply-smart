import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyNameFor, renamedTo, tidyName } from "../companyNames.js";

const withName = { ok: true as const, jobs: [], companyName: "Fulton Hogan" };
const withoutName = { ok: true as const, jobs: [] };
const failed = { ok: false as const, reason: "board not found (404)", status: 404 };

describe("companyNameFor", () => {
  const board = { job_board: "workday" as const, company_board_id: "fultonhogan.wd3/Fultonhogan" };

  it("uses the override first", () => {
    assert.equal(companyNameFor({ ...board, nameOverride: "Fulton Hogan Group" }, withName), "Fulton Hogan Group");
  });

  it("then the board's own name", () => {
    assert.equal(companyNameFor({ ...board, nameOverride: null }, withName), "Fulton Hogan");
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

  it("renames to a different name from the board", () => {
    assert.equal(renamedTo(company, { ...withName, companyName: "Bellroy" }), "Bellroy");
  });

  it("keeps the name when the board gives the same one or none", () => {
    assert.equal(renamedTo({ ...company, name: "Bellroy" }, { ...withName, companyName: "Bellroy" }), null);
    assert.equal(renamedTo({ ...company, name: "Bellroy Pty" }, withoutName), null);
    assert.equal(renamedTo({ ...company, name: "Bellroy Pty" }, failed), null);
  });

  it("keeps an override over the board's name", () => {
    assert.equal(renamedTo({ ...company, name: "bellroy", nameOverride: "Bellroy" }, { ...withName, companyName: "Careers" }), "Bellroy");
    assert.equal(renamedTo({ ...company, name: "Bellroy", nameOverride: "Bellroy" }, { ...withName, companyName: "Careers" }), null);
  });
});
