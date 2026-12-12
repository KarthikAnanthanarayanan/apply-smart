import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { JobBoard } from "../boards/shared/http.js";
import { employmentFromText, postedDaysAgo, withMetadata, workModeFromText } from "../metadata.js";
import { DAY_MS } from "../../shared/time.js";

// Real raw_data, one row for each kind of value each board stores, with long text fields left out.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/metadata.json", import.meta.url), "utf8")) as {
  board: JobBoard;
  title: string;
  raw: Record<string, unknown>;
}[];

function metadataOf(title: string) {
  const fixture = fixtures.find((f) => f.title === title);
  assert.ok(fixture, `no fixture titled "${title}"`);
  const { workMode, employmentType, postedAt } = withMetadata(fixture.board, fixture.raw, fixture.title).metadata;
  return [workMode, employmentType, postedAt];
}

describe("withMetadata on real raw_data", () => {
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
    ["workday: remoteType", "Vice President / Senior Vice President, Project Finance & Infrastructure", ["on_site", null, null]],
  ];
  for (const [name, title, expected] of cases) {
    it(name, () => assert.deepEqual(metadataOf(title), expected));
  }
});

function workdayPostedAt(text: string) {
  return withMetadata("workday", {}, "Nurse", text).metadata.postedAt;
}

function ashbyPostedAt(publishedAt: string) {
  return withMetadata("ashby", { publishedAt }, "x").metadata.postedAt;
}

function adMetadata(description: string, raw: Record<string, unknown> = {}) {
  return withMetadata("workday", { ...raw, description }, "Technician").metadata;
}

describe("withMetadata fallbacks", () => {
  it("takes intern or graduate from the title over the board's type", () => {
    const graduate = withMetadata("ashby", { employmentType: "FullTime" }, "2028 Technology Graduate Program").metadata;
    assert.equal(graduate.employmentType, "graduate");
    const intern = withMetadata("lever", { categories: { commitment: "Contract" } }, "Summer Internship").metadata;
    assert.equal(intern.employmentType, "internship");
    assert.equal(withMetadata("lever", {}, "International Sales Manager").metadata.employmentType, null);
  });

  it("reads hybrid or remote from location text, never on-site", () => {
    const remote = withMetadata("greenhouse", { location: { name: "Remote - Australia" } }, "Engineer").metadata;
    assert.equal(remote.workMode, "remote");
    const office = withMetadata("greenhouse", { location: { name: "On-site, Sydney" } }, "Engineer").metadata;
    assert.equal(office.workMode, null);
    const both = withMetadata("greenhouse", { location: { name: "Hybrid or Remote" } }, "Engineer").metadata;
    assert.equal(both.workMode, null);
  });

  it("dates Workday's 'Posted N Days Ago' to the day, and not '30+'", () => {
    const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    assert.equal(workdayPostedAt("Posted Today"), new Date(today).toISOString());
    assert.equal(workdayPostedAt("Posted Yesterday"), new Date(today - DAY_MS).toISOString());
    assert.equal(workdayPostedAt("Posted 3 Days Ago"), new Date(today - 3 * DAY_MS).toISOString());
    assert.equal(workdayPostedAt("Posted 30+ Days Ago"), null);
    assert.equal(postedDaysAgo(null), null);
  });

  it("drops a posting date in the future or before 2000", () => {
    assert.equal(ashbyPostedAt("2999-06-01T00:00:00Z"), null);
    assert.equal(ashbyPostedAt("1970-01-01T00:00:00Z"), null);
    assert.equal(ashbyPostedAt("not a date"), null);
  });

  it("reads the job type or work mode an ad states outright when the board's fields don't", () => {
    assert.equal(adMetadata("<p>This is a permanent full-time position.</p>").employmentType, "full_time");
    assert.equal(adMetadata("Please note this role is a 12 month fixed-term contract.").employmentType, "contract");
    assert.equal(adMetadata("Full-time, fixed-term position until December 2027.").employmentType, "contract");
    assert.equal(adMetadata("A permanent part-time opportunity is available.").employmentType, "part_time");
    assert.equal(adMetadata("<li>Casual role, flexible hours</li>").employmentType, "casual");
    assert.equal(adMetadata("Hired on a casual basis.").employmentType, "casual");
    assert.equal(adMetadata("Starts on a casual basis, then a permanent full-time role.").employmentType, null);
    assert.equal(adMetadata("We have full time or part time roles available.").employmentType, null);
    assert.equal(adMetadata("We offer full-time support to our clients.").employmentType, null);
    assert.equal(adMetadata("Join our hybrid working model, 3 days in the office.").workMode, "hybrid");
    assert.equal(adMetadata("This is a fully remote position based anywhere in Australia.").workMode, "remote");
    assert.equal(adMetadata("Work fully office-based, fully remote, or hybrid working: your choice.").workMode, null);
    assert.equal(adMetadata("A remote area nursing position in the Kimberley.").workMode, null);
    assert.equal(adMetadata("This is not a remote role.").workMode, null);
  });

  it("takes the board's fields and the title over what the ad says", () => {
    const onSite = withMetadata("ashby", { workplaceType: "OnSite", descriptionPlain: "Our hybrid working model" }, "Engineer").metadata;
    assert.equal(onSite.workMode, "on_site");
    const graduate = withMetadata("workday", { description: "A permanent full-time position" }, "Graduate Engineer").metadata;
    assert.equal(graduate.employmentType, "graduate");
  });

  it("returns nulls for a raw_data that isn't an object", () => {
    assert.deepEqual(withMetadata("ashby", null, "Engineer").metadata, { workMode: null, employmentType: null, postedAt: null });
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

function titleType(title: string) {
  return withMetadata("greenhouse", {}, title).metadata.employmentType;
}

describe("a job type from the title", () => {
  it("finds intern and graduate titles only", () => {
    assert.equal(titleType("Data Engineering Intern"), "internship");
    assert.equal(titleType("Graduate Registered Nurse 2027"), "graduate");
    assert.equal(titleType("Grad Software Engineer"), "graduate");
    assert.equal(titleType("Internal Auditor"), null);
    assert.equal(titleType("Postgraduate Research Officer"), null);
  });
});
