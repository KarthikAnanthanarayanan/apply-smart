import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { userIdFromToken } from "../auth.js";

const answer = (user: { id: string } | null, error: { name: string; status?: number; message: string } | null) => async () => ({
  data: { user },
  error,
});

describe("userIdFromToken", () => {
  it("returns the token's user", async () => {
    assert.equal(await userIdFromToken("t", answer({ id: "alice" }, null)), "alice");
  });

  it("returns null for a token Supabase rejects", async () => {
    assert.equal(await userIdFromToken("t", answer(null, { name: "AuthApiError", status: 403, message: "bad_jwt" })), null);
  });

  it("throws when Supabase Auth can't be reached, instead of treating the user as signed out", async () => {
    await assert.rejects(
      userIdFromToken("t", answer(null, { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" })),
      /unavailable/,
    );
    await assert.rejects(userIdFromToken("t", answer(null, { name: "AuthApiError", status: 503, message: "down" })), /unavailable/);
  });
});
