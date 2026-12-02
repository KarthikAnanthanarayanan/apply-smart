import { Hono, type Context } from "hono";
import { rateLimit } from "../middleware/rateLimit.js";
import type { ApiEnv, PublicDeps } from "../types.js";

export function clientAddress(c: Context<ApiEnv>): string {
  return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip")?.trim() || "unknown";
}

export function publicRoutes(deps: PublicDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const feedRate = rateLimit({ name: "job list", limit: 120, windowMs: 60_000, key: (c) => deps.clientAddress(c) });
  const statsRate = rateLimit({ name: "stats", limit: 60, windowMs: 60_000, key: (c) => deps.clientAddress(c) });

  routes.get("/jobs", feedRate, async (c) => {
    const page = await deps.listFeed(c.req.queries());
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ jobs: page.jobs, nextCursor: page.nextCursor, total: page.total });
  });

  routes.get("/stats", statsRate, async (c) => c.json(await deps.loadStats()));

  return routes;
}
