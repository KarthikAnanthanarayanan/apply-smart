import { describe, expect, it } from "vitest";
import { initialsOf } from "../format";

describe("format", () => {
  it("takes up to two initials, or the fallback", () => {
    expect(initialsOf("jack o'brien smith", "Me")).toBe("JO");
    expect(initialsOf("  ", "Me")).toBe("Me");
    expect(initialsOf(null, "You")).toBe("You");
  });
});
