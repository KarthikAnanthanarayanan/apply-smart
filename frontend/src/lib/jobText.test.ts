import { describe, expect, it } from "vitest";
import { employmentLabel, postedText, ringStyle, workModeLabel } from "./jobText";

const NOW = Date.parse("2026-12-03T10:00:00Z");

describe("postedText", () => {
  it("counts whole days and never weeks", () => {
    expect(postedText("2026-12-03T01:00:00Z", NOW)).toBe("Posted today");
    expect(postedText("2026-12-02T09:00:00Z", NOW)).toBe("Posted 1 day ago");
    expect(postedText("2026-11-12T10:00:00Z", NOW)).toBe("Posted 21 days ago");
  });

  it("has no tag without a date", () => {
    expect(postedText(null, NOW)).toBeNull();
    expect(postedText("not a date", NOW)).toBeNull();
  });

  it("calls a date a moment ahead of the clock today", () => {
    expect(postedText("2026-12-03T10:05:00Z", NOW)).toBe("Posted today");
  });
});

describe("tag labels", () => {
  it("names each job type and work mode, and nothing for none", () => {
    expect(employmentLabel("graduate")).toBe("Graduate program");
    expect(employmentLabel("full_time")).toBe("Full-time");
    expect(employmentLabel(null)).toBeNull();
    expect(workModeLabel("on_site")).toBe("On-site");
    expect(workModeLabel(null)).toBeNull();
  });
});

describe("ringStyle", () => {
  it("is brand from 75, slate from 50, and faded slate under 50", () => {
    expect(ringStyle(75)).toEqual({ colour: "var(--brand)", opacity: 1, tile: "var(--tint)" });
    expect(ringStyle(74)).toEqual({ colour: "var(--slate)", opacity: 1, tile: "var(--wash)" });
    expect(ringStyle(49)).toEqual({ colour: "var(--slate)", opacity: 0.4, tile: "var(--wash)" });
  });
});
