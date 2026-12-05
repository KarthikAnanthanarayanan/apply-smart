import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { rateLimit } from "../middleware/rateLimit.js";
import type { ApiDeps, ApiEnv } from "../types.js";

// The problems themselves are Gemini and db errors, which stay in the server's log.
const MAX_BODY_BYTES = 64 * 1024; // max profile size

const ROLE_LOOKUP_FAILED = "Some roles couldn't be looked up just now. Confirm again later to try them again.";

export function profileRoutes(deps: ApiDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  const limit = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "The request body is too large." }, 400),
  });

  // Each confirmation can embed new role summaries and the profile, and queues a scoring run.
  const confirmRate = rateLimit({
    name: "confirm",
    limit: 20,
    windowMs: 60 * 60_000,
  });

  const readRate = rateLimit({ name: "profile", limit: 120, windowMs: 60_000 });
  routes.get("/profile", readRate, async (c) => c.json(await deps.loadProfile(c.get("userId"))));

  routes.post("/profile/confirm", confirmRate, limit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "The request body must be JSON." }, 400);
    }
    const result = await deps.confirmProfile(c.get("userId"), body);
    if (!result.ok) return c.json({ error: result.reason }, 400);
    for (const error of result.errors) console.warn(`${c.req.method} ${c.req.path}: ${error}`);
    return c.json({
      ok: true,
      unmappedRoles: result.unmappedRoles,
      errors: result.errors.length > 0 ? [ROLE_LOOKUP_FAILED] : [],
    });
  });

  return routes;
}
