import { afterEach, describe, expect, it, vi } from "vitest";
import { requestAt, respondWith } from "../test/fetchMock";
import { chipParams, searchJobs, type Chip } from "./jobs";

const chip = (param: Chip["param"], value: string): Chip => ({ kind: "text", label: value, param, value });

afterEach(() => vi.unstubAllGlobals());

describe("chipParams", () => {
  it("repeats filters, joins words into one q and adds paging", () => {
    const params = chipParams([chip("role", "a"), chip("q", "react"), chip("role", "b"), chip("q", "remote")], {
      limit: "20",
      cursor: null,
    });
    expect(params.getAll("role")).toEqual(["a", "b"]);
    expect(params.get("q")).toBe("react remote");
    expect(params.get("limit")).toBe("20");
    expect(params.has("cursor")).toBe(false);
  });
});

describe("searchJobs", () => {
  it("sends the words as JSON without a token", async () => {
    const fetchMock = respondWith(200, { chips: [], source: "rules" });
    await searchJobs("nurse");
    const { init, headers } = requestAt(fetchMock);
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ text: "nurse" }));
    expect(headers.authorization).toBeUndefined();
  });
});
