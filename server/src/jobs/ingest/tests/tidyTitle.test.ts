import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tidyTitle } from "../tidyTitle.js";

describe("tidyTitle", () => {
  const CASES: [string, string][] = [
    ["GRADUATE ENGINEER - MECHANICAL **URGENT START** APPLY NOW!!", "Graduate Engineer - Mechanical"],
    ["*AI Technical Lead*", "AI Technical Lead"],
    ["*Banking Platforms Consultant (all levels)*", "Banking Platforms Consultant (all levels)"],
    ["ASSOCIATE CREATIVE DIRECTOR, SOCIAL", "Associate Creative Director, Social"],
    ["CENTER MANAGER / PTE TEST ADMINISTRATOR", "Center Manager / PTE Test Administrator"],
    ["CASUAL AM SORTER", "Casual AM Sorter"],
    ["FLEET FINANCE TEAM LEADER", "Fleet Finance Team Leader"],
    ["HEAD OF SALES AND MARKETING", "Head of Sales and Marketing"],
    ["Retail Assistant - Immediate Start!", "Retail Assistant"],
    ["Urgent: Forklift Driver", "Forklift Driver"],
    ["Registered Nurse (Urgent)", "Registered Nurse"],
    ["NEW - Store Manager", "Store Manager"],
    ["Hiring Now - Chef 🔥", "Chef"],
    ["Truck Driver - URGENTLY REQUIRED", "Truck Driver"],
    ["Now Hiring for 2027 - Client Advisor & Showroom Team - Sydney", "Client Advisor & Showroom Team - Sydney"],
    ["Facilities Manager | Soft Services Manager | | Mon to Fri", "Facilities Manager | Soft Services Manager | Mon to Fri"],
    ["Sous Chef - Busy Resort Needs YOU!", "Sous Chef - Busy Resort Needs YOU"],
  ];
  for (const [title, tidy] of CASES) it(`${title} -> ${tidy}`, () => assert.equal(tidyTitle(title), tidy));

  it("keeps words that name the job, and titles already tidy", () => {
    for (const title of [
      "Veterinarian - Urgent Care",
      "New Business Development Manager",
      "Software Engineer II, Platform Infrastructure & Developer Experience",
      "Casual Educator | Grovedale",
      "C++ Developer",
      "Co-op Student",
      "IT Support Officer",
      "CRA II/ SCRA (NSW/ VIC/ QLD)",
      "Head Chef - Don't Just Work. Explore! Chefs Wanted",
    ])
      assert.equal(tidyTitle(title), title);
  });

  it("leaves a title of nothing but noise as it was", () => {
    assert.equal(tidyTitle("APPLY NOW!!"), "APPLY NOW!!");
  });
});
