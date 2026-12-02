import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, chipParams, type Chip } from "./api";

const chip = (param: Chip["param"], value: string): Chip => ({ kind: "text", label: value, param, value });

function respond(status: number, body?: unknown) {
  const fetchMock = vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("chipParams", () => {
  it("repeats filters, joins words into one q and adds paging", () => {
    const params = chipParams([chip("role", "a"), chip("q", "react"), chip("role", "b"), chip("q", "remote")], { limit: "20", cursor: null });
    expect(params.getAll("role")).toEqual(["a", "b"]);
    expect(params.get("q")).toBe("react remote");
    expect(params.get("limit")).toBe("20");
    expect(params.has("cursor")).toBe(false);
  });
});

describe("api", () => {
  it("sends the bearer token and returns the body", async () => {
    const fetchMock = respond(200, { profile: null, matches: 0, scoring: false });
    await expect(api.profile("tok")).resolves.toEqual({ profile: null, matches: 0, scoring: false });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/profile");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });

  it("sends search text as JSON without a token", async () => {
    const fetchMock = respond(200, { chips: [], source: "rules" });
    await api.search("nurse");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ text: "nurse" }));
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("raises the server's error message with its status", async () => {
    respond(429, { error: "Too many requests" });
    const err = await api.stats().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ message: "Too many requests", status: 429 });
  });

  it("treats a missing resume as none yet", async () => {
    respond(404, { error: "Not found" });
    await expect(api.resume("tok")).resolves.toBeNull();
  });

  it("returns nothing for 204 and explains a network failure", async () => {
    respond(204);
    await expect(api.deleteAccount("tok")).resolves.toBeUndefined();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    await expect(api.stats()).rejects.toMatchObject({ status: 0, message: expect.stringContaining("couldn't reach") });
  });
});
