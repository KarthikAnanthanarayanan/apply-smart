import { describe, expect, it } from "vitest";
import { countText, replyText } from "./searchSummary";

describe("countText", () => {
  it("counts a user's matches, with a plus while more pages remain", () => {
    expect(countText({ count: 20, more: true, ready: true, filtersActive: false, totalJobs: 14774 })).toBe("20+ roles · best match first");
    expect(countText({ count: 1, more: false, ready: true, filtersActive: false, totalJobs: null })).toBe("1 role · best match first");
  });

  it("counts a visitor's jobs against the total", () => {
    expect(countText({ count: 19, more: false, ready: false, filtersActive: true, totalJobs: 14774 })).toBe("19 of 14,774 roles shown");
    expect(countText({ count: 14774, more: false, ready: false, filtersActive: false, totalJobs: 14774 })).toBe(
      "Showing the newest of 14,774 roles",
    );
  });
});

describe("replyText", () => {
  it("answers in plain words", () => {
    expect(replyText({ count: 0, more: false, ready: false })).toMatch(/^I couldn’t find a role/);
    expect(replyText({ count: 1, more: false, ready: false })).toBe("Here’s 1 role that fits.");
    expect(replyText({ count: 1200, more: false, ready: false })).toBe("Here are 1,200 roles that fit.");
    expect(replyText({ count: 20, more: true, ready: true })).toBe("Here are 20+ roles that fit. Your best matches are first.");
  });
});
