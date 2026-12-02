import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { runOnDemand } from "../../ai/llm/client/gate.js";
import { MAX_SEARCH_CHARS } from "../../jobs/search/interpret.js";
import { rateLimit } from "../middleware/rateLimit.js";
import type { ApiEnv, PublicDeps } from "../types.js";
import { validationMessage } from "../../shared/errors.js";

const SearchSchema = z.object(
  {
    text: z
      .string({ message: "text must be text." })
      .trim()
      .min(1, { message: "Describe the jobs you want first." })
      .max(MAX_SEARCH_CHARS, { message: `text can be at most ${MAX_SEARCH_CHARS} characters.` }),
  },
  { message: "The body must be a JSON object." },
);

export function clientAddress(c: Context<ApiEnv>): string {
  return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip")?.trim() || "unknown";
}

export function publicRoutes(deps: PublicDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const feedRate = rateLimit({ name: "job list", limit: 120, windowMs: 60_000, key: (c) => deps.clientAddress(c) });
  const searchRate = rateLimit({ name: "search", limit: 20, windowMs: 60_000, key: (c) => deps.clientAddress(c) });
  const statsRate = rateLimit({ name: "stats", limit: 60, windowMs: 60_000, key: (c) => deps.clientAddress(c) });
  const limit = bodyLimit({ maxSize: 4 * 1024, onError: (c) => c.json({ error: "The request body is too large." }, 400) });

  routes.get("/jobs", feedRate, async (c) => {
    const page = await deps.listFeed(c.req.queries());
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ jobs: page.jobs, nextCursor: page.nextCursor, total: page.total });
  });

  routes.post("/search", searchRate, limit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "The request body must be JSON." }, 400);
    }
    const parsed = SearchSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: validationMessage(parsed.error) }, 400);
    const result = await runOnDemand(() => deps.interpretSearch(parsed.data.text));
    return c.json(result);
  });

  routes.get("/stats", statsRate, async (c) => c.json(await deps.loadStats()));

  return routes;
}
