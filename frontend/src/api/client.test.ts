import { afterEach, describe, expect, it, vi } from "vitest";
import { requestAt, respondWith } from "../test/fetchMock";
import { ApiError, errorMessage, request } from "./client";

afterEach(() => vi.unstubAllGlobals());

describe("request", () => {
  it("sends the bearer token and returns the body", async () => {
    const fetchMock = respondWith(200, { ok: true });
    await expect(request("/profile", { token: "tok" })).resolves.toEqual({ ok: true });
    const { url, headers } = requestAt(fetchMock);
    expect(url).toBe("/api/v1/profile");
    expect(headers.authorization).toBe("Bearer tok");
  });

  it("raises the server's error message with its status", async () => {
    respondWith(429, { error: "Too many requests" });
    const err = await request("/stats").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ message: "Too many requests", status: 429 });
  });

  it("returns nothing for 204 and explains a network failure", async () => {
    respondWith(204);
    await expect(request("/account", { method: "DELETE" })).resolves.toBeUndefined();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("offline"))),
    );
    await expect(request("/stats")).rejects.toMatchObject({ status: 0, message: expect.stringContaining("couldn't reach") });
  });

  it("turns anything thrown into a message", () => {
    expect(errorMessage(new ApiError("Nope", 400))).toBe("Nope");
    expect(errorMessage("odd")).toBe("Something went wrong. Please try again.");
  });
});
