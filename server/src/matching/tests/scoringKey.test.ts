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
  it("is worked out from the job's own title, ad and company alone, whatever the title's case or spacing", () => {
    const keyed = AD("Toowoomba", "Permanent", "$40");
    assert.equal(scoringKey(keyed), scoringKey({ ...keyed, title: "  registered   NURSE " }));
    assert.equal(scoringKey({ ...keyed, normalised_title: "something else" } as typeof keyed), scoringKey(keyed));
  });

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
    assert.notEqual(
      scoringKey({ ...AD("Cairns", "Casual", "$45"), company_name: "Blue Care Agency" }),
      scoringKey(AD("Cairns", "Casual", "$45")),
    );
  });

  it("differs for a different role at the same company", () => {
    assert.notEqual(scoringKey({ ...AD("Cairns", "Casual", "$45"), title: "Enrolled Nurse" }), scoringKey(AD("Cairns", "Casual", "$45")));
  });

  it("is the same for jobs with no location", () => {
    const unplaced = { ...AD("Cairns", "Casual", "$45"), city: null, state: null };
    assert.equal(scoringKey(unplaced), scoringKey({ ...unplaced }));
  });

  // One aged care ad, posted for each centre, naming its place in the body.
  const AGED_CARE = (city: string, state: string, body: string) => ({
    title: `Registered Nurse - Casual - ${city}`,
    company_name: "The Salvation Army",
    city,
    state,
    raw_data: {
      description: [
        "<p>Number of Positions Available: 4</p>",
        `<h3>About the role</h3><p>${body}</p><p>You'll coordinate safe, individualised care for residents.</p>`,
        "<h3>About you</h3><ul><li>Current unrestricted AHPRA registration</li><li>National NDIS worker screening check</li></ul>",
      ].join(""),
    },
  });

  it("is the same when the ad names its own suburb, region, state and postcode anywhere in the text", () => {
    const keys = new Set([
      scoringKey(AGED_CARE("Rockhampton", "Queensland", "Join our centre based in Rockhampton & surrounding areas, QLD 4700.")),
      scoringKey({
        ...AGED_CARE(
          "Erina",
          "New South Wales",
          "Join our centre located in Erina and surrounding suburbs on the Central Coast, NSW 2250.",
        ),
        raw_data: {
          description: AGED_CARE(
            "Erina",
            "New South Wales",
            "Join our centre located in Erina and surrounding suburbs on the Central Coast, NSW 2250.",
          ).raw_data.description.replace("Positions Available: 4", "Positions Available: 3"),
        },
      }),
      scoringKey(AGED_CARE("Collaroy", "New South Wales", "Join our centre based in Collaroy on Sydney's Northern Beaches.")),
    ]);
    assert.equal(keys.size, 1);
  });

  it("ignores a stray break inside a word", () => {
    const body = "Join our centre in Goulburn.";
    const split = AGED_CARE("Goulburn", "New South Wales", body);
    split.raw_data.description = split.raw_data.description.replace("You'll coordinate", "You'll coord inate");
    assert.equal(scoringKey(split), scoringKey(AGED_CARE("Goulburn", "New South Wales", body)));
  });

  it("still tells apart ads whose requirements differ, wherever they are", () => {
    const without = AGED_CARE("Port Macquarie", "New South Wales", "Join our centre in Port Macquarie.");
    without.raw_data.description = without.raw_data.description.replace("<li>National NDIS worker screening check</li>", "");
    assert.notEqual(scoringKey(without), scoringKey(AGED_CARE("Erina", "New South Wales", "Join our centre in Erina.")));
  });

  it("keeps place names that are everyday words in job ads", () => {
    const driver = AGED_CARE("Erina", "New South Wales", "You'll need a driver's licence.");
    const none = AGED_CARE("Erina", "New South Wales", "You'll need a licence.");
    assert.notEqual(scoringKey(driver), scoringKey(none));
  });
});
