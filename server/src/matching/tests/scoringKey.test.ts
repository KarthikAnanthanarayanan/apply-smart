import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scoringKey } from "../scoringKey.js";

// One BlueCare community nursing ad, as it's posted in each place.
const AD = (place: string, status: string, pay: string) => ({
  title: "Registered Nurse",
  company_name: "UnitingCare",
  city: place,
  state: "Queensland",
  raw_data: {
    description: [
      "<p>Registered Nurse | BlueCare | Community Care</p>",
      `<ul><li>Employment Status : ${status}</li><li>Location : ${place} &amp; Surrounding Areas</li>`,
      `<li>Remuneration : ${pay} + Super + Salary Packaging</li><li>Roster : Must be available Mon, Wed &amp; Thur</li></ul>`,
      `<p>Make a meaningful difference with BlueCare in ${place}. You'll visit clients at home and plan their care.</p>`,
      "<p>Permanent Part Time</p>",
      "<h3>About you</h3><ul><li>Current AHPRA registration</li><li>A current driver's licence</li></ul>",
    ].join(""),
  },
});

describe("scoringKey", () => {
  it("is the same for one ad posted in different places, statuses and pay", () => {
    const keys = new Set([
      scoringKey(AD("Cairns", "Permanent Part Time", "$45.29 - $57.06")),
      scoringKey(AD("Bundaberg", "Casual", "$45.29 – $57.06 p/hr + Casual Loading")),
      scoringKey({ ...AD("Mount Gravatt", "Full Time", "$46 p/h"), title: "Registered Nurse - Mount Gravatt" }),
    ]);
    assert.equal(keys.size, 1);
  });

  it("differs when the ad asks for something else", () => {
    const other = AD("Cairns", "Casual", "$45");
    other.raw_data.description = other.raw_data.description.replace("A current driver's licence", "Palliative care experience");
    assert.notEqual(scoringKey(other), scoringKey(AD("Cairns", "Casual", "$45")));
  });

  it("never joins two companies' ads, even word for word the same", () => {
    assert.notEqual(scoringKey({ ...AD("Cairns", "Casual", "$45"), company_name: "Blue Care Agency" }), scoringKey(AD("Cairns", "Casual", "$45")));
  });

  it("differs for a different role at the same company", () => {
    assert.notEqual(scoringKey({ ...AD("Cairns", "Casual", "$45"), title: "Enrolled Nurse" }), scoringKey(AD("Cairns", "Casual", "$45")));
  });

  it("is the same for jobs with no location", () => {
    const unplaced = { ...AD("Cairns", "Casual", "$45"), city: null, state: null };
    assert.equal(scoringKey(unplaced), scoringKey({ ...unplaced }));
  });
});
