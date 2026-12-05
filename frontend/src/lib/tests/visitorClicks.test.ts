import { afterEach, describe, expect, it } from "vitest";
import { STORAGE_KEYS } from "../storage";
import { visitorClicks } from "../visitorClicks";

describe("visitorClicks", () => {
  afterEach(() => localStorage.clear());

  it("moves a visitor's Applied list from the key it had before the rename", () => {
    const saved = { j1: { at: "2026-12-01T00:00:00.000Z", job: { jobId: "j1", title: "Analyst" } } };
    localStorage.setItem("applysmart:clicked", JSON.stringify(saved));
    expect(visitorClicks().map((click) => click.job.jobId)).toEqual(["j1"]);
    expect(localStorage.getItem("applysmart:clicked")).toBeNull();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.visitorClicks)!)).toEqual(saved);
  });
});
