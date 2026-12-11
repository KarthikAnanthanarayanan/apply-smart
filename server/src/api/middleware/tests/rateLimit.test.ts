import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "node:test";
import { Hono } from "hono";
import { rateLimit } from "../rateLimit.js";
import type { ApiEnv } from "../../types.js";

describe("rateLimit", () => {
  it("limits each user separately, and lets them in again once the window passes", async () => {
    const limited = new Hono<ApiEnv>();
    limited.use("*", async (c, next) => {
      c.set("userId", c.req.header("x-test-user")!);
      await next();
    });
    limited.post("/", rateLimit({ name: "upload", limit: 2, windowMs: 500 }), (c) => c.json({ ok: true }));
    const post = (user: string) => limited.request("/", { method: "POST", headers: { "x-test-user": user } });

    assert.equal((await post("alice")).status, 200);
    assert.equal((await post("alice")).status, 200);
    const third = await post("alice");
    assert.equal(third.status, 429);
    assert.equal(third.headers.get("retry-after"), "1");
    assert.match(((await third.json()) as { error: string }).error, /Too many upload requests/);

    assert.equal((await post("bob")).status, 200);

    await sleep(510); // alice's requests have left the window
    assert.equal((await post("alice")).status, 200);
    assert.equal((await post("alice")).status, 200);
    assert.equal((await post("alice")).status, 429);
  });
});
