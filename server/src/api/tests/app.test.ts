import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ResumeStatus } from "../../resumes/resumes.js";
import { createApp, type ApiDeps } from "../app.js";

const TOKENS: Record<string, string> = { "alice-token": "alice", "bob-token": "bob" };
const RESUMES: Record<string, ResumeStatus> = {
  alice: { resumeId: "r-alice", status: "ready", error: null, profile: null },
  bob: { resumeId: "r-bob", status: "failed", error: "No text was found", profile: null },
};

function app(overrides: Partial<ApiDeps> = {}) {
  return createApp({
    userIdFromToken: async (token) => TOKENS[token] ?? null,
    loadResumeStatus: async (userId) => RESUMES[userId] ?? null,
    confirmProfile: async () => ({ ok: true, unmappedRoles: [], errors: [] }),
    ...overrides,
  });
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe("API auth", () => {
  for (const [method, path] of [
    ["GET", "/resume"],
    ["POST", "/profile/confirm"],
  ] as const) {
    it(`rejects ${method} ${path} without a token`, async () => {
      const res = await app().request(path, { method });
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: "Sign in to continue." });
    });

    it(`rejects ${method} ${path} with an invalid token`, async () => {
      const res = await app().request(path, { method, headers: auth("forged") });
      assert.equal(res.status, 401);
    });
  }
});

describe("GET /resume", () => {
  it("returns the signed-in user's resume", async () => {
    const res = await app().request("/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { id: "r-alice", parse_status: "ready", gemini_profile: null });
  });

  it("can't read another user's resume", async () => {
    // Alice names Bob every way a client could; only her token decides whose resume is read.
    const asked: string[] = [];
    const res = await app({
      loadResumeStatus: async (userId) => {
        asked.push(userId);
        return RESUMES[userId] ?? null;
      },
    }).request("/resume?userId=bob&user_id=bob", {
      headers: { ...auth("alice-token"), "x-user-id": "bob" },
    });
    assert.deepEqual(asked, ["alice"]);
    assert.equal(((await res.json()) as { id: string }).id, "r-alice");
  });

  it("includes parse_error only when parsing failed", async () => {
    const res = await app().request("/resume", { headers: auth("bob-token") });
    assert.deepEqual(await res.json(), { id: "r-bob", parse_status: "failed", parse_error: "No text was found" });
  });

  it("returns 404 when the user has no resume", async () => {
    const res = await app({ loadResumeStatus: async () => null }).request("/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 404);
  });

  it("hides internal errors", async () => {
    const res = await app({
      loadResumeStatus: async () => {
        throw new Error("connection string postgres://secret");
      },
    }).request("/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 500);
    assert.doesNotMatch(await res.text(), /secret|at /);
  });
});

describe("POST /profile/confirm", () => {
  it("returns 400 with the validation message for invalid input", async () => {
    const { confirmProfile } = await import("../../resumes/confirmProfile.js");
    const res = await app({
      // The real validation runs first and returns before touching the database.
      confirmProfile: (userId, body) => confirmProfile(undefined as never, userId, body),
    }).request("/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify({ wanted_roles: [], city: null, state: "Narnia", level: "boss" }),
    });
    assert.equal(res.status, 400);
    const { error } = (await res.json()) as { error: string };
    assert.match(error, /"Narnia" isn't an Australian state/);
  });

  it("returns 400 for a body that isn't JSON", async () => {
    const res = await app().request("/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{not json",
    });
    assert.equal(res.status, 400);
  });

  it("confirms for the token's user and returns the result", async () => {
    const calls: [string, unknown][] = [];
    const body = { wanted_roles: ["Nurse"], city: "Sydney", state: "NSW", level: "mid", userId: "bob" };
    const res = await app({
      confirmProfile: async (userId, input) => {
        calls.push([userId, input]);
        return { ok: true, unmappedRoles: ["Nurse"], errors: [] };
      },
    }).request("/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, unmappedRoles: ["Nurse"], errors: [] });
    assert.equal(calls[0]![0], "alice");
  });
});
