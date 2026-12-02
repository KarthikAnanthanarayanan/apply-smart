import { Hono } from "hono";
import type { ApiDeps, ApiEnv } from "../types.js";

// Gets job matches per resume

export function matchesRoutes(deps: ApiDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.get("/matches", async (c) => {
    const page = await deps.listMatches(c.get("userId"), c.req.query(), c.req.queries());
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ matches: page.matches, nextCursor: page.nextCursor });
  });

  return routes;
}
