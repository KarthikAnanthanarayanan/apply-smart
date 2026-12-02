import { expect, it } from "vitest";
import { ringOffset } from "./ringOffset";

it("turns a score into the ring's dash offset", () => {
  expect(ringOffset(100)).toBe("0");
  expect(ringOffset(0)).toBe("188.5");
});
