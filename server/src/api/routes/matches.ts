import { Hono } from "hono";
import { rateLimit } from "../middleware/rateLimit.js";
import type { ApiDeps, ApiEnv } from "../types.js";

export function matchesRoutes(deps: ApiDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.get("/matches", async (c) => {
    const page = await deps.listMatches(c.get("userId"), c.req.query());
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ matches: page.matches, nextCursor: page.nextCursor });
  });

  // Each search embeds its text with Gemini.
  const searchRate = rateLimit({ name: "search", limit: 60, windowMs: 60 * 60_000 });

  routes.get("/matches/search", searchRate, async (c) => {
    const page = await deps.searchMatches(c.get("userId"), c.req.query());
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ results: page.results });
  });

  return routes;
}
