import { describe, expect, it } from "vitest";
import { viewFromHash } from "../router";

describe("viewFromHash", () => {
  it("reads each page and falls back to Jobs", () => {
    expect(viewFromHash("#how")).toBe("how");
    expect(viewFromHash("#profile")).toBe("profile");
    expect(viewFromHash("#privacy")).toBe("privacy");
    expect(viewFromHash("")).toBe("jobs");
    expect(viewFromHash("#nowhere")).toBe("jobs");
  });
});
