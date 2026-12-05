import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { rateLimit } from "../middleware/rateLimit.js";
import { streamScoring } from "../scoringStream.js";
import type { ApiDeps, ApiEnv } from "../types.js";

// Gets job matches per resume

const NO_JOB = "That job is no longer open.";
const MAX_SEEN = 50; // job ids in one POST /matches/seen

const SeenSchema = z.object({ jobIds: z.array(z.uuid()).min(1).max(MAX_SEEN) });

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
    const userId = c.get("userId");
    const appliedAt = await deps.setApplied(userId, jobId.data, applied);
    if (appliedAt === undefined) return c.json({ error: NO_JOB }, 404);
    // Apply takes a job out of Yours and Undo or Move back puts one in: a scoring run tops Yours back up to its size
    // rule (or trims it) at once. A failure to queue it is logged; the nightly run does it anyway.
    await deps.topUpYours(userId).catch((err: unknown) => console.error("Queueing a top-up of Yours failed:", err));
    // Recorded for retraining before answering, so an Apply and its Undo are recorded in order (the page doesn't wait
    // on the answer); a failure is logged and never fails the move.
    await deps.feedback
      .outcome(userId, jobId.data, applied ? 1 : -1)
      .catch((err: unknown) => console.error("Recording an outcome failed:", err));
    return c.json({ jobId: jobId.data, appliedAt });
  };
  routes.post("/matches/:jobId/applied", appliedRate, setApplied(true));
  routes.delete("/matches/:jobId/applied", appliedRate, setApplied(false));

  // The jobs of Yours the user has just seen (in its top 20, at least half on screen for 800ms, each once a session),
  // sent in batches by the page. Only jobs in the top 20 of the user's own Yours list are recorded.
  const seenRate = rateLimit({ name: "seen", limit: 30, windowMs: 60_000 });
  const seenLimit = bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: "The request body is too large." }, 400) });
  routes.post("/matches/seen", seenRate, seenLimit, async (c) => {
    const body = SeenSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `jobIds must be 1 to ${MAX_SEEN} job ids.` }, 400);
    const recorded = await deps.feedback.seen(c.get("userId"), [...new Set(body.data.jobIds)]);
    return c.json({ recorded });
  });

  return routes;
}
