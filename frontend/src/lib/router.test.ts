import { describe, expect, it } from "vitest";
import { direction, viewFromHash } from "./router";

describe("viewFromHash", () => {
  it("reads each page and falls back to Jobs", () => {
    expect(viewFromHash("#how")).toBe("how");
    expect(viewFromHash("#profile")).toBe("profile");
    expect(viewFromHash("#privacy")).toBe("privacy");
    expect(viewFromHash("")).toBe("jobs");
    expect(viewFromHash("#nowhere")).toBe("jobs");
  });
});

describe("direction", () => {
  it("goes forward along jobs, how, profile, privacy and back the other way", () => {
    expect(direction("jobs", "how")).toBe("forward");
    expect(direction("how", "profile")).toBe("forward");
    expect(direction("privacy", "jobs")).toBe("back");
    expect(direction("profile", "how")).toBe("back");
  });
});
