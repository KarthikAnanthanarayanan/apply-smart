import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { rateLimit } from "../middleware/rateLimit.js";
import { streamScoring } from "../scoringStream.js";
import type { ApiDeps, ApiEnv } from "../types.js";

// Gets job matches per resume

const NO_JOB = "That job is no longer open.";

export function matchesRoutes(deps: ApiDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  const listRate = rateLimit({ name: "match list", limit: 120, windowMs: 60_000 });
  routes.get("/matches", listRate, async (c) => {
    const page = await deps.listMatches(c.get("userId"), c.req.query(), c.req.queries());
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ matches: page.matches, nextCursor: page.nextCursor, counts: page.counts });
  });

  // The user's scoring run as it goes (api/scoringStream.ts). A page opens it after confirming, or on loading mid-run.
  const streamRate = rateLimit({ name: "match stream", limit: 60, windowMs: 60_000 });
  routes.get("/matches/stream", streamRate, (c) => streamSSE(c, (sse) => streamScoring(sse, c.get("userId"), deps.scoring)));

  // The jobs not graded for the user, newest posted first: their More roles.
  routes.get("/matches/others", listRate, async (c) => {
    const page = await deps.listOtherJobs(c.get("userId"), c.req.queries());
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ jobs: page.jobs, nextCursor: page.nextCursor });
  });

  // Marks the user's own match applied (POST) or moves it back to their open matches (DELETE).
  const appliedRate = rateLimit({ name: "applied", limit: 120, windowMs: 60_000 });
  const setApplied = (applied: boolean) => async (c: Context<ApiEnv>) => {
    const jobId = z.uuid().safeParse(c.req.param("jobId"));
    if (!jobId.success) return c.json({ error: "jobId must be a job's id." }, 400);
    const appliedAt = await deps.setApplied(c.get("userId"), jobId.data, applied);
    if (appliedAt === undefined) return c.json({ error: NO_JOB }, 404);
    return c.json({ jobId: jobId.data, appliedAt });
  };
  routes.post("/matches/:jobId/applied", appliedRate, setApplied(true));
  routes.delete("/matches/:jobId/applied", appliedRate, setApplied(false));

  return routes;
}
