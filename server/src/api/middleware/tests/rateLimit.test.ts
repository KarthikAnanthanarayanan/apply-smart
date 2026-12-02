import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Hono } from "hono";
import { rateLimit } from "../rateLimit.js";
import type { ApiEnv } from "../../types.js";

function app(now: () => number) {
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("userId", c.req.header("x-test-user")!);
    await next();
  });
  app.post("/", rateLimit({ name: "upload", limit: 2, windowMs: 60_000, now }), (c) => c.json({ ok: true }));
  return app;
}

describe("rateLimit", () => {
  it("limits each user separately, and lets them in again once the window passes", async () => {
    let time = 0;
    const limited = app(() => time);
    const post = (user: string) => limited.request("/", { method: "POST", headers: { "x-test-user": user } });

    assert.equal((await post("alice")).status, 200);
    time = 10_000;
    assert.equal((await post("alice")).status, 200);
    const third = await post("alice");
    assert.equal(third.status, 429);
    assert.equal(third.headers.get("retry-after"), "50");
    assert.match(((await third.json()) as { error: string }).error, /Too many upload requests/);

    assert.equal((await post("bob")).status, 200);

    time = 60_001; // alice's first request has left the window
    assert.equal((await post("alice")).status, 200);
    assert.equal((await post("alice")).status, 429);
  });

  it("forgets users whose requests have all left the window once it holds many, so it doesn't grow forever", async () => {
    let time = 0;
    const store = new Map<string, number[]>();
    const limited = new Hono<ApiEnv>();
    limited.use("*", async (c, next) => {
      c.set("userId", c.req.header("x-test-user")!);
      await next();
    });
    limited.post("/", rateLimit({ name: "upload", limit: 2, windowMs: 60_000, now: () => time, pruneAt: 3, store }), (c) =>
      c.json({ ok: true }),
    );
    const post = (user: string) => limited.request("/", { method: "POST", headers: { "x-test-user": user } });

    for (const user of ["a", "b", "c"]) await post(user);
    time = 50_000;
    await post("c");
    time = 70_000;
    await post("d");
    assert.deepEqual([...store.keys()].sort(), ["c", "d"]);
  });
});
