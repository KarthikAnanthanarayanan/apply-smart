import { describe, expect, it } from "vitest";
import { countText } from "./searchSummary";

describe("countText", () => {
  it("counts a user's matches, with a plus while more pages remain", () => {
    expect(countText({ count: 20, more: true, ready: true, filtersActive: false, totalJobs: 14774 })).toBe("20+ roles · best match first");
    expect(countText({ count: 1, more: false, ready: true, filtersActive: false, totalJobs: null })).toBe("1 role · best match first");
  });

  it("orders the Applied list by when the user applied", () => {
    expect(countText({ count: 3, more: false, ready: true, applied: true, filtersActive: false, totalJobs: null })).toBe(
      "3 roles · most recently applied first",
    );
  });

  it("counts a visitor's jobs against the total", () => {
    expect(countText({ count: 19, more: false, ready: false, filtersActive: true, totalJobs: 14774 })).toBe("19 of 14,774 roles shown");
    expect(countText({ count: 14774, more: false, ready: false, filtersActive: false, totalJobs: 14774 })).toBe(
      "Showing recent entry-level roles first, then the newest of 14,774 roles",
    );
  });
});
