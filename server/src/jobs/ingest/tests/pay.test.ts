import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { payLabel, readPay } from "../pay.js";

const label = (text: string) => payLabel(readPay(text));

// Lines in the shapes Australian ads use, and what a card shows for each. null: no pay.
const PAY: [string, string | null][] = [
  // Annual ranges and single figures
  ["- $95,000 - $105,000 + Superannuation.", "$95k–$105k"],
  ["- Competitive salary $132,533 to $187,198 p.a. (Academic Level B/C) + 17% superannuation", "$133k–$187k"],
  ["- Full-time equivalent base salary will be in the range $120,317 to $134,893 + 17% super (HEW Level 8).", "$120k–$135k"],
  ["Expected Salary - $80K/yr - $130K/yr", "$80k–$130k"],
  ["- Annual Base Salary Range - AUD $75,000 - $95,000 plus superannuation and applicable benefits.", "$75k–$95k"],
  ["The annual salary range for this position is AUD 180,000 to 190,000 + superannuation plus performance bonus.", "$180k–$190k"],
  ["Compensation Range: $180,000 to $215,000 AUD base plus bonus and equity.", "$180k–$215k"],
  ["- Base Salary $132,533 - $157,381 (level B) plus 17% Superannuation", "$133k–$157k"],
  ["Salary: $78k-$85k + super", "$78k–$85k"],
  ["Package: $78-85k plus super", "$78k–$85k"],
  ["Salary between $80,000 and $90,000 depending on experience", "$80k–$90k"],
  ["APS 5 ($98,000 - $105,000) plus 15.4% super", "$98k–$105k"],
  ["- 💸 $73K base salary + $42K OTE Commissions (uncapped) + Super", "$73k"],
  ["- OTE $90,000 (Base + Super + Monthly + Annual Bonus + Profit bonus)", "$90k"],
  ["Salary: $110,000 package", "$110k"],
  ["$95,000 + bonus", "$95k"],
  ["$120k package incl. bonus", "$120k"],
  // Up to and from
  ["Salary up to $120,000 plus super", "Up to $120k"],
  ["- Salary from $110,000 – $130,000+ plus superannuation, based on experience.", "$110k–$130k"],
  ["Salary: From $91,365.95 + 12% superannuation", "From $91k"],
  ["Salary: From $108, 795.03 + 12% superannuation", "From $109k"],
  ["- Competitive salary at Academic Level B (from $ 119,915 p.a plus 17% superannuation)", "From $120k"],
  ["- Big Pay, Bigger Growth – circa $170,000+ total remuneration , competitive rates", "From $170k"],
  ["Earn up to $185k base", "Up to $185k"],
  ["The minimum salary for a Senior Associate in this role is AUD 89,000 including superannuation.", "From $89k"],
  // Alternative bands on one line make one range
  ["Salary: Level B: $129,019 - $153,204 p.a. (pro rata) or Level C: $158,040 - $182,228 p.a. (pro rata) plus 17% super", "$129k–$182k"],
  ["Salary: Level D - $183,859 - $202,556 or Level E - $236,824 p.a. plus 17% superannuation", "$184k–$237k"],
  ["- Salary Academic Level B ($119,915 - $142,402) / Level C ($146,897 - $169,387) + 17% Superannuation", "$120k–$169k"],
  [
    "Salary: OT/SW Grade 4 ($107,260 - $122,548 per annum pro rata); RPN Grade 4 NP75 - NP77 ($121,274 - $130,603 per annum pro rata)",
    "$107k–$131k",
  ],
  ["Typically $29 to $34 an hour plus super for temp work, or around $55,000 to $65,000 plus super for permanent roles", "$29–$34/hr"],
  ["Starting pay is $125k, up to $145k for the right applicant.", "$125k–$145k"],
  ["The on-target earnings (OTE) range for this position is $180k−$230k AUD (OTE) 70/30 plus benefits.", "$180k–$230k"],
  ["- Starting from approximately $30 per hour plus shift penalties, overtime and super", "From $30/hr"],
  // Hourly
  ["- Remuneration : $59.66 per hour + Super + NFP Salary Packaging", "$59.66/hr"],
  ["- Part Time Hourly Rate: $33.33 per hour", "$33.33/hr"],
  ["Monday - Friday: $34.96 per hour", "$34.96/hr"],
  ["- Competitive Pay : $33 - $47 per hour + super, rewarding the important role you play every day.", "$33–$47/hr"],
  ["Early Starts | Outdoor Work | Team Environment | $40.01 per hour", "$40.01/hr"],
  ["Casual Educator | $38.71 – $47.68 per hour | Torquay, VIC", "$38.71–$47.68/hr"],
  ["- Remuneration : $45.29 - $57.06 + Super + Not for Profit Salary Packaging", "$45.29–$57.06/hr"],
  ["- Remuneration: $30.05 p/hr ($37.56 p/hr casual) + Super", "$30.05/hr"],
  ["Salary: $69.29 + super + Enterprise Agreement entitlements", "$69.29/hr"],
  ["- Industrial Acid/ Chemical -Resistant Tiler : $65 PH + 15% night shift loading", "$65/hr"],
  ["- Pay rate of $38.36 per hour + penalties for overtime", "$38.36/hr"],
  ["$40/hr + super", "$40/hr"],
  ["Hourly rate $36 - $42", "$36–$42/hr"],
  ["$40hr - $43hr + Super (Based on Experience)", "$40–$43/hr"],
  ["- $55+ per hour plus penalties", "From $55/hr"],
  ["A salary package of up to $110k dependent on experience", "Up to $110k"],
  ["Salary: $ 34.4158 to $ 40.5763 per hr (based on qualification and experience hours) + Super", "$34.42–$40.58/hr"],
  // Daily
  ["Day rate: $650 + super", "$650/day"],
  ["$650 per day, 6 month contract", "$650/day"],
  ["$700 day rate plus super", "$700/day"],
  ["Rate: $800 - $900 p/d", "$800–$900/day"],
  // Not pay
  ["- Salary packaging options and tax benefits of up to $15,900 plus additional $2650 in entertainment per year available!", null],
  ["- $13 guaranteed once your first submission is reviewed and approved", null],
  ["- Generating an average annual contract value of approximately $35K per transaction.", null],
  ["g leader with approximately 43,000 employees worldwide and revenue of $16 billion in 2025.", null],
  ["- A USD$500 Home office setup if you're a remote employee.", null],
  ["learning and development allowance of up to AUD 1,000 a year", null],
  ["- Extra pay for split shifts: Earn an additional $21 per day whenever you work a split shift", null],
  ["- Referral Rewards : Earn up to $750 for every successful referral and help us grow our exceptional team.", null],
  ["- $1,500 annual professional development allowance", null],
  ["Passport Discount – Access to a network of gyms across Australia from $15/week", null],
  ["world's largest international underwriting agencies (or MGAs) with US$3.4bn GWP.", null],
  ["goals and provide relevant solutions across commercial lending up to $1.5M", null],
  ["claiming up to $60 a month towards your bill.", null],
  ["We'll give you $295 a year to spend on items or activities that support your wellness", null],
  ["- Up to $35,000 in retention bonuses over 5 years ($15k in the first two years!)", null],
  ["It recently surpassed $200M in annual recurring revenue (ARR)", null],
  ["Field - United States - US: $134,390 - $162,843", null],
  ["- Rewards of up to $20,000 through the Referral Program", null],
  ["Manage a $500,000 annual budget across three sites", null],
  ["Over $100,000 in sales each quarter", null],
  ["Salary sacrifice up to $15,900 tax free", null],
  ["$32.18 + Loadings + Performance Incentives", null],
  ["Base salary NZD $120,000 - $140,000", null],
  ["Salary is determined by various factors. The projected range for this position is $62,000.00 to $141,000.00 (annualized USD).", null],
  ["$1,200 per week", null],
  ["- Proven Performance: Demonstrable history of exceeding annual sales/order intake targets of $40M+ within the sector.", null],
  ["- HECS reduction for eligible candidates – up to $62,000 toward your HECS debt over four years", null],
  ["- Health and wellbeing: Enjoy up to $30 flu vaccination rebate and discounted health insurance options.", null],
  ["Commission: earn up to $50,000 on top of base", null],
];

describe("readPay", () => {
  for (const [text, expected] of PAY) {
    it(`${expected ?? "no pay"}: ${text.slice(0, 70)}`, () => assert.equal(label(text), expected));
  }

  it("takes the first line that states pay, skipping amounts that aren't", () => {
    const ad = [
      "We have revenue of $2 billion.",
      "- Up to $2,000 referral bonus",
      "- $68.94 per hour + super + short-term incentives + retention bonuses",
      "- Salary $90,000",
    ].join("\n");
    assert.deepEqual(readPay(ad), { min: 68.94, max: 68.94, unit: "hour" });
  });

  it("keeps a range's ends apart, and leaves out a range too wide to be one job's pay", () => {
    assert.deepEqual(readPay("Salary $78,000 - $85,000"), { min: 78_000, max: 85_000, unit: "year" });
    assert.equal(readPay("Salary $40,000 - $200,000"), null);
    assert.equal(readPay("Salary $90,000 - $80,000"), null);
  });

  it("leaves out pay beyond believable limits", () => {
    assert.equal(readPay("Salary: $900,000"), null);
    assert.equal(readPay("Pay: $8 per hour"), null);
    assert.equal(readPay("$5,000 per day"), null);
  });
});

describe("payLabel", () => {
  it("shows thousands a year, and dollars (with cents only when there are some) an hour or a day", () => {
    assert.equal(payLabel({ min: 78_000, max: 85_000, unit: "year" }), "$78k–$85k");
    assert.equal(payLabel({ min: 95_400, max: 95_400, unit: "year" }), "$95k");
    assert.equal(payLabel({ max: 120_000, unit: "year" }), "Up to $120k");
    assert.equal(payLabel({ min: 90_000, unit: "year" }), "From $90k");
    assert.equal(payLabel({ min: 40, max: 40, unit: "hour" }), "$40/hr");
    assert.equal(payLabel({ min: 32.5, max: 40, unit: "hour" }), "$32.50–$40/hr");
    assert.equal(payLabel({ min: 650, max: 650, unit: "day" }), "$650/day");
    assert.equal(payLabel({ max: 45, unit: "hour" }), "Up to $45/hr");
    assert.equal(payLabel(null), null);
  });

  it("shows one figure when a range's ends round to the same", () => {
    assert.equal(payLabel({ min: 95_100, max: 95_400, unit: "year" }), "$95k");
  });
});
