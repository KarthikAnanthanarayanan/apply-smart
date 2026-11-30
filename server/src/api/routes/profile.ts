import { Hono } from "hono";
import type { ApiDeps, ApiEnv } from "../types.js";

export function profileRoutes(deps: ApiDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.post("/profile/confirm", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "The request body must be JSON." }, 400);
    }
    const result = await deps.confirmProfile(c.get("userId"), body);
    if (!result.ok) return c.json({ error: result.reason }, 400);
    return c.json({
      ok: true,
      unmappedRoles: result.unmappedRoles,
      errors: result.errors,
    });
  });

  return routes;
}
