import { describe, expect, it } from "vitest";
import { dayMonth, initialsOf } from "../format";

describe("format", () => {
  it("names the day a role was applied to in Sydney time", () => {
    expect(dayMonth("2026-12-04T02:00:00Z")).toBe("4 Dec");
    expect(dayMonth("2026-12-03T14:30:00Z")).toBe("4 Dec");
  });

  it("takes up to two initials, or the fallback", () => {
    expect(initialsOf("jack o'brien smith", "Me")).toBe("JO");
    expect(initialsOf("  ", "Me")).toBe("Me");
    expect(initialsOf(null, "You")).toBe("You");
  });
});
