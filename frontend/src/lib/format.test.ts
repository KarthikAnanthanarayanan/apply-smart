import { describe, expect, it } from "vitest";
import { datesText, dayMonth, initialsOf, levelLabel, sameRoles, thousandsPlus } from "./format";

describe("format", () => {
  it("names the day a role was applied to in Sydney time", () => {
    expect(dayMonth("2026-12-04T02:00:00Z")).toBe("4 Dec");
    expect(dayMonth("2026-12-03T14:30:00Z")).toBe("4 Dec");
  });

  it("rounds big counts down to a thousands-plus figure", () => {
    expect(thousandsPlus(14774)).toBe("14,000+");
    expect(thousandsPlus(999)).toBe("999");
  });

  it("takes up to two initials, or the fallback", () => {
    expect(initialsOf("jack o'brien smith", "Me")).toBe("JO");
    expect(initialsOf("  ", "Me")).toBe("Me");
    expect(initialsOf(null, "You")).toBe("You");
  });

  it("labels levels and dates", () => {
    expect(levelLabel("entry")).toBe("Entry");
    expect(datesText("2021", null)).toBe("2021 – present");
    expect(datesText(null, null)).toBe("");
  });

  it("compares role lists ignoring case, order, spaces and repeats", () => {
    expect(sameRoles(["Electrician ", "leading hand"], ["Leading Hand", "electrician", "Electrician"])).toBe(true);
    expect(sameRoles(["Electrician"], ["Electrician", "Foreman"])).toBe(false);
  });
});
