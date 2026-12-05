import { Hono } from "hono";
import { rateLimit } from "../middleware/rateLimit.js";
import type { ApiEnv, PublicDeps } from "../types.js";
import { isFirstPage } from "../../jobs/search/listFeed.js";

export const FIRST_PAGE_CACHE = "public, max-age=60, stale-while-revalidate=600";

export function publicRoutes(deps: PublicDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const feedRate = rateLimit({ name: "job list", limit: 120, windowMs: 60_000, key: (c) => deps.clientAddress(c) });
  const statsRate = rateLimit({ name: "stats", limit: 60, windowMs: 60_000, key: (c) => deps.clientAddress(c) });

  // The first page is the same for every visitor (cachedFirstPage): browsers and proxies may keep it a minute, and show
  // it for ten more while they fetch it again.
  routes.get("/jobs", feedRate, async (c) => {
    const query = c.req.queries();
    const page = await deps.listFeed(query);
    if (!page.ok) return c.json({ error: page.reason }, 400);
    if (isFirstPage(query)) c.header("Cache-Control", FIRST_PAGE_CACHE);
    return c.json({ jobs: page.jobs, nextCursor: page.nextCursor, total: page.total });
  });

  routes.get("/stats", statsRate, async (c) => c.json(await deps.loadStats()));

  return routes;
}
