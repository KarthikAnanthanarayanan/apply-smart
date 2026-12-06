import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { explicitlyAustralian, isTownName, placeJob } from "../normalise.js";

const place = (text: string, company?: string) => placeJob({ locations: [{ text }] }, company);
const isAustralian = (text: string, company?: string) => place(text, company).country === "Australia";

describe("placeJob with a 5-digit number before the place", () => {
  it("keeps it when the text says Australia (a Leidos site code)", () => {
    assert.equal(isAustralian("10755 Symonston Australia"), true);
  });
});

describe("placeJob keeps Australian locations", () => {
  for (const [text, city, state] of [
    ["Sydney, NSW", "Sydney", "New South Wales"],
    ["Sydney, New South Wales, Australia", "Sydney", "New South Wales"],
    ["Melbourne", "Melbourne", "Victoria"],
    ["Gold Coast", "Gold Coast", "Queensland"],
    ["Darwin, NT", "Darwin", "Northern Territory"],
    ["Waterloo, Sydney", "Sydney", "New South Wales"],
    ["Ultimo", "Ultimo", "New South Wales"],
    ["Perth, WA", "Perth", "Western Australia"],
    ["Fremantle, WA", "Fremantle", "Western Australia"],
    ["Joondalup, WA", "Joondalup", "Western Australia"],
    ["Atwell, WA 6164", "Atwell", "Western Australia"],
    ["Australia, New South Wales, Sydney, 2178", "Sydney", "New South Wales"],
    ["Dandenong South, VIC", "Dandenong", "Victoria"],
    ["Singapore OR Sydney", "Sydney", "New South Wales"],
    ["Hong Kong, Sydney", "Sydney", "New South Wales"],
    ["AU: Melbourne: (260 Burwood Rd)", "Melbourne", "Victoria"],
    ["Australia- Sydney", "Sydney", "New South Wales"],
    ["Sydney Office", "Sydney", "New South Wales"],
    ["Melbourne, AUS", "Melbourne", "Victoria"],
    // Workday writes some locations without commas.
    ["Richmond VIC Australia", "Richmond", "Victoria"],
    ["Burleigh Heads QLD Australia", "Burleigh Heads", "Queensland"],
    ["Geelong Victoria", "Geelong", "Victoria"],
    ["AU Queensland Remote", null, "Queensland"],
    ["Western Australia", null, "Western Australia"],
    ["Western Australia, Australia", null, "Western Australia"],
    ["Remote, South Australia", null, "South Australia"],
    ["Sydney New South Wales Australia", "Sydney", "New South Wales"],
    ["Perth Western Australia", "Perth", "Western Australia"],
    ["Darwin Northern Territory", "Darwin", "Northern Territory"],
    ["Asia Pacific > Australia > Western Australia > Perth > Airnorth", "Perth", "Western Australia"],
    ["ASIA > AUS > Western Australia > Perth 5901 - TNF", "Perth", "Western Australia"],
  ] as const) {
    it(text, () => assert.deepEqual(place(text), { city, state, country: "Australia" }));
  }

  for (const text of [
    "Remote - Australia",
    "Australia (Remote)",
    "AU",
    "Sydney or Melbourne",
    "Australia; Santa Clara, California, United States",
    "Australia, Singapore, Malaysia, Hong Kong, Korea, Japan",
    "APAC - Australia; Singapore",
    "Fully remote, home-based in Melbourne or Southern Australia (AEST/AEDT)",
    // Region code first, as Workday sites often write it.
    "NSW - Sydney",
    "VIC - Melbourne",
    "SA - Adelaide",
    "WA - Perth",
    "NT - Darwin",
    "AU - Sydney",
  ]) {
    it(text, () => assert.equal(isAustralian(text), true));
  }

  it("a suburb that shares the company's name still counts with a state", () => {
    assert.equal(isAustralian("Atwell, WA 6164", "atwellgroup"), true);
  });
});

describe("placeJob reads a place followed by area words", () => {
  for (const [text, city, state] of [
    ["Sydney CBD Area", "Sydney", "New South Wales"],
    ["Melbourne CBD", "Melbourne", "Victoria"],
    ["Brisbane CBD Area", "Brisbane", "Queensland"],
    ["Parramatta Area", "Parramatta", "New South Wales"],
    ["Perth Metro", "Perth", "Western Australia"],
  ] as const) {
    it(text, () => {
      const { city: c, state: s } = place(text);
      assert.deepEqual({ city: c, state: s }, { city, state });
    });
  }

  it("still rejects a foreign place followed by area words", () => {
    assert.equal(isAustralian("London Area"), false);
    assert.equal(isAustralian("Seattle Metro"), false);
  });
});

describe("placeJob rejects places outside Australia", () => {
  for (const text of [
    // Look-alikes of Australian places.
    "Melbourne, FL",
    "Perth, Scotland",
    "Remote - US",
    "Victoria, TX",
    "Victoria, BC",
    "Brisbane, CA ; Remote",
    "Palm Beach, FL",
    "Granville, Ohio",
    "Sunbury, OH",
    "Maryland",
    "Clayton",
    "City, State",
    "Victoria, Victoria, Hong Kong",
    "Melbourne, Florida, United States",
    "Newcastle, England",
    "Newcastle",
    "Austin (AUS)",
    "West Palm Beach",
    // "City, WA" is Washington unless the Australian city is the bigger one.
    "Bellevue, WA",
    "Redmond, WA",
    "Kirkland, WA",
    "Seattle, WA",
    "Seattla, Wa",
    "Mt Vernon, WA",
    "Chattaroy, WA",
    "Auburn, WA",
    // WA alongside clearly US places.
    "New York, NY / Sunnyvale, CA / Bellevue, WA",
    "New York, NY; Pittsburgh, PA; Seattle, WA",
    "Bellevue, WA, United States; New York, New York, United States; Washington D.C.",
    "Remote or Seattle, WA",
    // A store number before the place isn't an Australian postcode (Petco on Workday).
    "0257 - Spokane East, WA",
    "1263 - Interbay, WA",
    // A European postcode before the place (Sprinter in Catalonia).
    "P.C. Garrofa Park. Ctra. de la Guixa 41, 08500 Vic",
    // US ZIP codes have 5 digits.
    "Saint Albans, VT 05478",
    "Auburn, WA 98002",
    "Perth Amboy, NJ 08862",
    // A foreign region code before the place (Workday sites).
    "FL - Melbourne",
    "NC - Rockingham",
    "TX - Victoria",
    "FL - Maitland",
    "CA - Brisbane",
    "BC - Victoria",
    "UK - London Victoria - 7th Floor",
    // A Canadian postcode, and a store number hiding the state.
    "Victoria, BC V9B 5E3",
    "Melbourne, FL #0126",
    // A Canadian care home named after its city.
    "Victoria, BC - Sunrise of Victoria",
    // A store number after WA isn't a Western Australian postcode (Lowe's on Workday).
    "Lakewood, WA 1081",
    "Mount Vernon, WA 0035",
    // A Scottish county after the place (Pulse on Greenhouse).
    "Perth, Perthshire",
  ]) {
    it(text, () => assert.equal(isAustralian(text), false));
  }

  it("a location that is just the company's name (Atwell, a Perth suburb, for atwellgroup)", () => {
    assert.equal(isAustralian("Atwell", "atwellgroup"), false);
  });
});

describe("placeJob leaves ambiguous locations rejected", () => {
  for (const text of ["APAC", "Asia Pacific", "Remote", "WA", "Remote, WA", "Latin America"]) {
    it(text, () => assert.equal(isAustralian(text), false));
  }
});

describe("placeJob with offices", () => {
  it("uses an office only when the job's own location doesn't say", () => {
    const melbourne = { address: "Melbourne, Victoria, Australia" };
    assert.equal(
      placeJob({ locations: [{ text: "Multiple" }], offices: [{ text: "Kitchener, ON, Canada" }, melbourne] }).city,
      "Melbourne",
    );
    assert.equal(placeJob({ locations: [{ text: "United States" }], offices: [melbourne] }).country, null);
  });

  it("lets offices outside Australia overrule a bare suburb name", () => {
    // Heritage Park is an apartment community in Irvine, California, and a small Queensland suburb.
    const job = { locations: [{ text: "Heritage Park" }], offices: [{ text: "Irvine, California, United States" }] };
    assert.equal(placeJob(job).country, null);
  });

  it("doesn't use an Australian office for a place named mostly elsewhere when another office is abroad", () => {
    // Pulse: York with offices in Manchester and Sydney is the NHS job in York, England.
    const offices = [{ text: "57 Spring Gardens, Manchester, M2 2BY" }, { text: "189 Kent Street, Sydney, NSW 2000" }];
    assert.equal(placeJob({ locations: [{ text: "York" }], offices }).country, null);
    assert.equal(placeJob({ locations: [{ text: "York" }], offices: offices.slice(1) }).city, "Sydney");
  });
});

describe("placeJob confirms an ambiguous state or territory before calling a job Australian", () => {
  for (const [text, city, state] of [
    ["Canberra, ACT", "Canberra", "Australian Capital Territory"],
    ["Braddon ACT 2612", "Braddon", "Australian Capital Territory"],
    ["Fyshwick, ACT 2609", null, "Australian Capital Territory"],
    ["Perth, WA", "Perth", "Western Australia"],
    ["Adelaide, SA", "Adelaide", "South Australia"],
    ["Adelaide SA 5000", "Adelaide", "South Australia"],
    ["Darwin, NT", "Darwin", "Northern Territory"],
    ["Alice Springs NT 0870", "Alice Springs", "Northern Territory"],
    ["Hobart, TAS", "Hobart", "Tasmania"],
    ["Launceston TAS 7250", "Launceston", "Tasmania"],
    ["Melbourne, VIC", "Melbourne", "Victoria"],
    ["Melbourne, Victoria, Australia", "Melbourne", "Victoria"],
    ["Richmond VIC", "Richmond", "Victoria"],
    ["Docklands, Victoria", "Docklands", "Victoria"],
    ["Victoria, Australia", null, "Victoria"],
    ["Tuggeranong, Australian Capital Territory", null, "Australian Capital Territory"],
  ] as const) {
    it(text, () => assert.deepEqual(place(text), { city, state, country: "Australia" }));
  }

  for (const text of ["Canberra", "Perth", "Adelaide", "Darwin", "Hobart", "Melbourne", "Hobart, TAS / London, UK"]) {
    it(`${text} (a capital on its own or next to a foreign office)`, () => assert.equal(isAustralian(text), true));
  }

  for (const text of [
    // ING's office codes.
    "ACT - Amsterdam - Acanthus",
    "ACT",
    // Washington.
    "Bellevue, WA",
    "Spokane, WA",
    // Saudi Arabia, and South America.
    "Riyadh, SA",
    "Jeddah, SA",
    "Remote - SA",
    "Sao Paulo, SA",
    // Canada's Northwest Territories.
    "Yellowknife, NT",
    "Hay River, NT",
    // Vic in Catalonia.
    "08500 Vic",
    "Vic, Barcelona",
    "Vic",
    // TAS as a code.
    "TAS",
    "TAS - Berlin",
    // Victoria in British Columbia, Hong Kong, Texas and the Seychelles.
    "Victoria",
    "Victoria, British Columbia",
    "Victoria, Hong Kong",
    "Victoria, Texas",
    "Victoria, Seychelles",
    "Victoria, Mahe, Seychelles",
    "Victoria, VIC",
    "Langford, Victoria",
  ]) {
    it(text, () => assert.equal(isAustralian(text), false));
  }
});

describe("placeJob on very long text", () => {
  it("reads a huge location quickly, by its start", () => {
    for (const text of ["Sydney NSW" + " ".repeat(100_000) + "x", "Sydney" + " ".repeat(100_000) + "NSW", "-".repeat(100_000)]) {
      const started = performance.now();
      placeJob({ locations: [{ text }], offices: [{ address: text }] });
      assert.ok(performance.now() - started < 1_000, `took ${performance.now() - started}ms for ${text.slice(0, 12)}...`);
    }
    assert.equal(placeJob({ locations: [{ text: "Sydney NSW" + " ".repeat(100_000) + "x" }] }).state, "New South Wales");
  });
});

describe("placeJob with a US state or Canadian province", () => {
  for (const text of ["Orlando, FL (Maitland)", "1107 Pompano Beach, FL - Melbourne", "USA FL - Maitland", "USA CA - Brisbane"]) {
    it(`${text} is in that state, not the Australian place of the same name`, () => assert.equal(isAustralian(text), false));
  }

  for (const text of ["Canada - Sydney", "United States of America - Melbourne"]) {
    it(`${text} is in that country, as Workday writes "Country - City"`, () => assert.equal(place(text).country, null));
  }

  for (const text of [
    "North America > USA > Washington > Perth",
    "EMEA > UK > Scotland > Perth",
    "Europe > Perth",
    "United States > Perth",
  ]) {
    it(`${text} is inside the country it names`, () => assert.equal(place(text).country, null));
  }

  for (const text of ["NZ Auckland", "US Seattle", "GB London", "ZA East London, SA 5201", "PE Lima, WA 6000", "MX Monterrey, NT 0800"]) {
    it(`${text} is abroad`, () => assert.equal(place(text).country, null));
  }

  it("NH Collection Sydney, a hotel, isn't New Hampshire", () => {
    const placed = placeJob({ locations: [{ text: "NH Collection Sydney" }, { address: "Australia" }] });
    assert.equal(placed.country, "Australia");
  });

  for (const text of [
    "AUS Sydney NSW",
    "Canada Bay",
    "Jordan Springs",
    "Hong Kong, Sydney",
    "ST LEONARDS, NSW",
    "MT GRAVATT, QLD",
    "AU Sydney",
    "AU Melbourne, VIC",
    "LA PEROUSE NSW",
    "LA PEROUSE, NSW",
    "GIN GIN",
    "BEN BOYD, NSW",
    "LA TROBE, VIC 3086",
    "BEN NEVIS, VIC 3375",
    "LA TROBE VIC Australia",
  ]) {
    it(`${text} stays Australian`, () => assert.equal(isAustralian(text), true));
  }
});

describe("placeJob with a job listed in more places than any one country has", () => {
  const capitals = ["Ottawa", "Vienna", "Port of Spain", "Tallinn", "Canberra", "Pretoria", "Warsaw", "Bern", "Cairo", "Brussels"];
  const worldwide = Array.from({ length: 15 }, () => capitals).flat();

  it("places it by its primary location only (The Flex's London job in 145 capitals)", () => {
    const locations = ["London, United Kingdom", ...worldwide].map((text) => ({ text }));
    assert.equal(placeJob({ locations }).country, null);
  });

  it("still places one whose primary location is Australian", () => {
    const locations = ["Canberra, ACT", ...worldwide].map((text) => ({ text }));
    assert.equal(placeJob({ locations }).country, "Australia");
  });

  it("keeps a job open in a handful of countries, Australia among them", () => {
    const locations = ["Singapore", "Philippines", "Indonesia", "Australia", "Thailand"].map((text) => ({ text }));
    assert.equal(placeJob({ locations }).country, "Australia");
  });
});

describe("explicitlyAustralian", () => {
  it("is true only when the text names Australia, a state or territory", () => {
    assert.equal(explicitlyAustralian("Sydney, Australia"), true);
    assert.equal(explicitlyAustralian("Angle Vale, SA 5117"), true);
    assert.equal(explicitlyAustralian("Brisbane, Queensland"), true);
    assert.equal(explicitlyAustralian("Melbourne"), false);
    assert.equal(explicitlyAustralian("Riverwood"), false);
    assert.equal(explicitlyAustralian(null), false);
  });
});

describe("placeJob with a town that's also overseas and a short state that's also a code", () => {
  for (const [text, state] of [
    ["Montague, TAS, Australia", "Tasmania"],
    ["Denison, VIC, AU", "Victoria"],
    ["Malaga, WA, Australia", "Western Australia"],
    ["Wingfield SA Australia", "South Australia"],
    ["AU - VIC - Collins", "Victoria"],
  ]) {
    it(`places ${text} in ${state}, as it names Australia`, () => {
      assert.equal(place(text).country, "Australia");
      assert.equal(place(text).state, state);
    });
  }

  for (const text of ["Montague, TAS", "Denison, VIC", "Bellevue, WA", "Victoria, BC, Canada", "Richmond, VIC, United States"]) {
    it(`still leaves ${text} unplaced, as nothing says Australia or a foreign region does`, () => {
      assert.equal(isAustralian(text), false);
    });
  }
});

describe("placeJob finds the place in an Australian location's words", () => {
  const inAustralia = (text: string) => placeJob({ locations: [{ text }, { address: "Australia" }] });

  for (const [text, city, state] of [
    ["Sydney-New South Wales-Australia", "Sydney", "New South Wales"],
    ["Coffs Harbour-New South Wales-Australia", "Coffs Harbour", "New South Wales"],
    ["Australia | CQ | Rockhampton Branch", "Rockhampton", "Queensland"],
    ["Australia | NT | Alice Springs Branch", "Alice Springs", "Northern Territory"],
    ["AUS Work-at-Home New South Wales", null, "New South Wales"],
    ["Australia Pyrmont New South Wales", "Pyrmont", "New South Wales"],
  ] as const) {
    it(text, () => assert.deepEqual(place(text), { city, state, country: "Australia" }));
  }

  for (const [text, city, state] of [
    ["Sydney International House 3 Sussex St", "Sydney", "New South Wales"],
    ["Melbourne 161 Collins Street Level 5", "Melbourne", "Victoria"],
    ["Mascot", "Mascot", "New South Wales"],
    ["Kallangur Community", "Kallangur", "Queensland"],
    ["Busy Bees at Pimpama", "Pimpama", "Queensland"],
    ["Porter Lodge, Minto", "Minto", "New South Wales"],
  ] as const) {
    it(`${text}, under an Australian listing`, () => assert.deepEqual(inAustralia(text), { city, state, country: "Australia" }));
  }

  for (const text of [
    "Tonsley | Higher Education Officer Level 6 | Closes 07 Dec 2026",
    "Gateshead, Lake Macquarie",
    "Campus Flinders",
    "Freshwater",
  ]) {
    it(`leaves ${text} without a place rather than guess`, () =>
      assert.deepEqual(inAustralia(text), { city: null, state: null, country: "Australia" }));
  }

  it("never takes a place from a foreign location in the same text", () => {
    assert.deepEqual(place("Australia; Perth, Scotland"), { city: null, state: null, country: "Australia" });
  });
});

describe("isTownName", () => {
  it("knows Australian cities and towns in any case, and nothing else", () => {
    for (const town of ["Bannockburn", "pacific paradise", "Wagga-Wagga", "BALLARAT"]) assert.ok(isTownName(town), town);
    for (const text of ["nurse", "london", ""]) assert.ok(!isTownName(text), text);
  });
});
