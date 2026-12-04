import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { JobBoard } from "../boards/shared/http.js";
import { employmentFromText, employmentFromTitle, jobMetadata, postedDaysAgo, workModeFromText } from "../metadata.js";

// Real raw_data, one row for each kind of value each board stores, with long text fields left out.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/metadata.json", import.meta.url), "utf8")) as {
  board: JobBoard;
  title: string;
  lastUpdated: string;
  raw: Record<string, unknown>;
}[];

const NOW = Date.parse("2026-12-03T00:00:00Z");

function metadataOf(title: string) {
  const fixture = fixtures.find((f) => f.title === title);
  assert.ok(fixture, `no fixture titled "${title}"`);
  const { workMode, employmentType, postedAt } = jobMetadata(fixture.board, fixture.raw, {
    title: fixture.title,
    lastUpdated: fixture.lastUpdated,
    now: NOW,
  });
  return [workMode, employmentType, postedAt];
}

describe("jobMetadata on real raw_data", () => {
  const cases: [string, string, (string | null)[]][] = [
    [
      "ashby: workplaceType, employmentType, publishedAt",
      "Technical Support Engineer",
      ["hybrid", "full_time", "2026-11-27T03:24:50.929Z"],
    ],
    ["ashby: OnSite", "Global Account Manager, Strategic Account", ["on_site", "full_time", "2026-11-27T04:33:33.908Z"]],
    ["ashby: no workplaceType", "Head of Marketing, APJ", [null, "full_time", "2026-10-07T04:04:21.082Z"]],
    ["bamboohr: locationType 1 is remote, no dates", "Nurse Practitioner", ["remote", "full_time", null]],
    ["bamboohr: locationType 2 is hybrid", "Customer Success Specialist - Entry Level", ["hybrid", "full_time", null]],
    ["bamboohr: locationType 0 is on-site", "Project Engineer", ["on_site", "full_time", null]],
    ["greenhouse: Workplace Type field", "Senior Media Planner", ["hybrid", null, "2026-11-20T03:43:04.000Z"]],
    [
      "greenhouse: Time Type field, first_published",
      "Software Engineer II, Observability",
      [null, "full_time", "2026-11-20T07:52:33.000Z"],
    ],
    ["greenhouse: remote location text", "Senior Partner Manager", ["remote", null, "2026-10-09T02:51:04.000Z"]],
    ["greenhouse: no fields", "Business Development Representative", [null, null, "2025-10-02T16:21:24.000Z"]],
    ["jobadder: last detail is the work type", "Registered Nurse", [null, "part_time", "2026-11-19T00:00:00.000Z"]],
    ["jobadder: Permanent / Full Time", "Associate Nurse Unit Manager - Iona", [null, "full_time", "2026-11-12T00:00:00.000Z"]],
    ["lever: workplaceType and commitment", "NOC Engineer", ["on_site", "full_time", "2026-11-24T23:40:15.684Z"]],
    ["rippling: workplaceType per location, no type or date", "Account Manager, SMB APAC", ["on_site", null, null]],
    [
      "smartrecruiters: neither remote nor hybrid is on-site",
      "Relocate to Ireland - Water Opportunities",
      ["on_site", "full_time", "2026-10-29T09:28:29.192Z"],
    ],
    ["smartrecruiters: hybrid", "Senior Electrical Engineer", ["hybrid", "full_time", "2026-08-05T06:06:40.826Z"]],
    ["teamtailor: JSON-LD employmentType, date_published", "Systems Support Team Leader", [null, "full_time", "2026-08-07T04:53:30.000Z"]],
    ["workable: telecommuting", "Data and Reporting Analyst", ["remote", "full_time", "2026-12-01T00:00:00.000Z"]],
    [
      "workday: remoteType, and a stored posting day",
      "Vice President / Senior Vice President, Project Finance & Infrastructure",
      ["on_site", null, "2026-11-25T00:00:00.000Z"],
    ],
    ["workday: a 30+ days date is no posting date", "Senior Sales Executive  - IDV", [null, null, null]],
  ];
  for (const [name, title, expected] of cases) {
    it(name, () => assert.deepEqual(metadataOf(title), expected));
  }
});

describe("jobMetadata fallbacks", () => {
  it("takes intern or graduate from the title over the board's type", () => {
    const graduate = jobMetadata("ashby", { employmentType: "FullTime" }, { title: "2028 Technology Graduate Program" });
    assert.equal(graduate.employmentType, "graduate");
    const intern = jobMetadata("lever", { categories: { commitment: "Contract" } }, { title: "Summer Internship" });
    assert.equal(intern.employmentType, "internship");
    assert.equal(jobMetadata("lever", {}, { title: "International Sales Manager" }).employmentType, null);
  });

  it("reads hybrid or remote from location text, never on-site", () => {
    const remote = jobMetadata("greenhouse", { location: { name: "Remote - Australia" } }, { title: "Engineer" });
    assert.equal(remote.workMode, "remote");
    const office = jobMetadata("greenhouse", { location: { name: "On-site, Sydney" } }, { title: "Engineer" });
    assert.equal(office.workMode, null);
    const both = jobMetadata("greenhouse", { location: { name: "Hybrid or Remote" } }, { title: "Engineer" });
    assert.equal(both.workMode, null);
  });

  it("dates Workday's 'Posted N Days Ago' to the day, and not '30+'", () => {
    const now = Date.parse("2026-12-03T05:00:00Z");
    const posted = (text: string) => jobMetadata("workday", {}, { title: "Nurse", postedOnText: text, now }).postedAt;
    assert.equal(posted("Posted Today"), "2026-12-03T00:00:00.000Z");
    assert.equal(posted("Posted Yesterday"), "2026-12-02T00:00:00.000Z");
    assert.equal(posted("Posted 3 Days Ago"), "2026-11-30T00:00:00.000Z");
    assert.equal(posted("Posted 30+ Days Ago"), null);
    assert.equal(postedDaysAgo(null, now), null);
  });

  it("drops a posting date in the future or before 2000", () => {
    const at = (publishedAt: string) => jobMetadata("ashby", { publishedAt }, { title: "x", now: NOW }).postedAt;
    assert.equal(at("2027-06-01T00:00:00Z"), null);
    assert.equal(at("1970-01-01T00:00:00Z"), null);
    assert.equal(at("not a date"), null);
  });

  it("reads the job type or work mode an ad states outright when the board's fields don't", () => {
    const ad = (description: string, raw: Record<string, unknown> = {}) =>
      jobMetadata("workday", { ...raw, description }, { title: "Technician" });
    assert.equal(ad("<p>This is a permanent full-time position.</p>").employmentType, "full_time");
    assert.equal(ad("Please note this role is a 12 month fixed-term contract.").employmentType, "contract");
    assert.equal(ad("Full-time, fixed-term position until December 2027.").employmentType, "contract");
    assert.equal(ad("A permanent part-time opportunity is available.").employmentType, "part_time");
    assert.equal(ad("<li>Casual role, flexible hours</li>").employmentType, "casual");
    assert.equal(ad("Hired on a casual basis.").employmentType, "casual");
    assert.equal(ad("Starts on a casual basis, then a permanent full-time role.").employmentType, null);
    assert.equal(ad("We have full time or part time roles available.").employmentType, null);
    assert.equal(ad("We offer full-time support to our clients.").employmentType, null);
    assert.equal(ad("Join our hybrid working model, 3 days in the office.").workMode, "hybrid");
    assert.equal(ad("This is a fully remote position based anywhere in Australia.").workMode, "remote");
    assert.equal(ad("Work fully office-based, fully remote, or hybrid working: your choice.").workMode, null);
    assert.equal(ad("A remote area nursing position in the Kimberley.").workMode, null);
    assert.equal(ad("This is not a remote role.").workMode, null);
  });

  it("takes the board's fields and the title over what the ad says", () => {
    const onSite = jobMetadata("ashby", { workplaceType: "OnSite", descriptionPlain: "Our hybrid working model" }, { title: "Engineer" });
    assert.equal(onSite.workMode, "on_site");
    const graduate = jobMetadata("workday", { description: "A permanent full-time position" }, { title: "Graduate Engineer" });
    assert.equal(graduate.employmentType, "graduate");
  });

  it("returns nulls for a raw_data that isn't an object", () => {
    assert.deepEqual(jobMetadata("ashby", null, { title: "Engineer" }), { workMode: null, employmentType: null, postedAt: null });
  });
});

describe("employmentFromText", () => {
  it("reads each board's words and codes", () => {
    const cases: [string, string | null][] = [
      ["Full-time", "full_time"],
      ["FULL_TIME", "full_time"],
      ["FullTime", "full_time"],
      ["fulltime_permanent", "full_time"],
      ["Indefinite (FT)", "full_time"],
      ["Part time", "part_time"],
      ["PART_TIME", "part_time"],
      ["Casual", "casual"],
      ["CONTRACTOR", "contract"],
      ["Contract or Temp", "contract"],
      ["Maximum Term (Fixed Term)", "contract"],
      ["Full-Time Max Term", "contract"],
      ["Temp to Perm", "contract"],
      ["Intern", "internship"],
      ["Permanent", null],
      ["Regular", null],
      ["Other", null],
      ["Variable time", null],
      ["Permanent Part-Time / Casual", null],
      ["", null],
    ];
    for (const [text, expected] of cases) assert.equal(employmentFromText(text), expected, text);
  });
});

describe("workModeFromText", () => {
  it("reads each board's words and codes", () => {
    const cases: [string, string | null][] = [
      ["OnSite", "on_site"],
      ["ON_SITE", "on_site"],
      ["onsite", "on_site"],
      ["On-Site", "on_site"],
      ["In Office", "on_site"],
      ["Hybrid", "hybrid"],
      ["HYBRID", "hybrid"],
      ["Remote", "remote"],
      ["TELECOMMUTE", "remote"],
      ["Hybrid or Remote Eligible", null],
      ["Field Based", null],
      ["Yes", null],
    ];
    for (const [text, expected] of cases) assert.equal(workModeFromText(text), expected, text);
  });
});

describe("employmentFromTitle", () => {
  it("finds intern and graduate titles only", () => {
    assert.equal(employmentFromTitle("Data Engineering Intern"), "internship");
    assert.equal(employmentFromTitle("Graduate Registered Nurse 2027"), "graduate");
    assert.equal(employmentFromTitle("Grad Software Engineer"), "graduate");
    assert.equal(employmentFromTitle("Internal Auditor"), null);
    assert.equal(employmentFromTitle("Postgraduate Research Officer"), null);
  });
});
