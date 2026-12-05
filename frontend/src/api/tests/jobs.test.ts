import { describe, expect, it } from "vitest";
import { listParams } from "../jobs";

describe("listParams", () => {
  it("sends the keywords and paging, leaving out what's empty", () => {
    expect(listParams("react developer", 20, "abc").toString()).toBe("q=react+developer&limit=20&cursor=abc");
    expect(listParams("", 20).toString()).toBe("limit=20");
  });
});
