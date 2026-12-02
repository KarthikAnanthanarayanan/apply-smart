import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyNameFor, renamedTo, tidyName } from "../companyNames.js";

const withName = { ok: true as const, jobs: [], companyName: "Fulton Hogan" };
const withoutName = { ok: true as const, jobs: [] };
const failed = { ok: false as const, reason: "board not found (404)", status: 404 };

describe("companyNameFor", () => {
  const board = { job_board: "workday" as const, company_board_id: "fultonhogan.wd3/Fultonhogan" };

  it("uses the board's own name first", () => {
    assert.equal(companyNameFor(board, withName), "Fulton Hogan");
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

  it("keeps a placeholder when the board gives no name", () => {
    assert.equal(renamedTo(company, withoutName), null);
    assert.equal(renamedTo(company, failed), null);
  });
});
