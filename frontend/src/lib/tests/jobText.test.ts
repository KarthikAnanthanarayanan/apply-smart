import { describe, expect, it } from "vitest";
import { countText, postedText } from "../jobText";

const NOW = Date.parse("2026-12-03T10:00:00Z");

describe("postedText", () => {
  it("counts whole days up to 20, then weeks, then 2+ months", () => {
    expect(postedText("2026-12-03T01:00:00Z", NOW)).toBe("Today");
    expect(postedText("2026-12-02T09:00:00Z", NOW)).toBe("1 day ago");
    expect(postedText("2026-11-13T10:00:00Z", NOW)).toBe("20 days ago");
    expect(postedText("2026-11-12T10:00:00Z", NOW)).toBe("3 weeks ago");
    expect(postedText("2026-10-08T10:00:00Z", NOW)).toBe("8 weeks ago");
    expect(postedText("2026-10-07T10:00:00Z", NOW)).toBe("2+ months ago");
  });

  it("has no tag without a date", () => {
    expect(postedText(null, NOW)).toBeNull();
    expect(postedText("not a date", NOW)).toBeNull();
  });

  it("calls a date a moment ahead of the clock today", () => {
    expect(postedText("2026-12-03T10:05:00Z", NOW)).toBe("Today");
  });
});

describe("countText", () => {
  it("shortens a thousand and up", () => {
    expect(countText(999)).toBe("999");
    expect(countText(1000)).toBe("1k");
    expect(countText(16233)).toBe("16.2k");
  });
});
