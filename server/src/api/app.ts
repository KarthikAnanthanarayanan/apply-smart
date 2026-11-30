import { Hono } from "hono";
import type { ConfirmResult } from "../resumes/confirmProfile.js";
import type { ResumeStatus } from "../resumes/resumes.js";

// Everything the routes need, passed in so tests can run the app without Supabase or pg-boss.
export interface ApiDeps {
  userIdFromToken: (token: string) => Promise<string | null>; // null when the token isn't valid
  loadResumeStatus: (userId: string) => Promise<ResumeStatus | null>;
  confirmProfile: (userId: string, body: unknown) => Promise<ConfirmResult>;
}

type Env = { Variables: { userId: string } };

export function createApp(deps: ApiDeps): Hono<Env> {
  const app = new Hono<Env>();

  // The user always comes from the verified token, never from the request.
  app.use("*", async (c, next) => {
    const [scheme, token] = (c.req.header("authorization") ?? "").split(" ");
    const userId =
      scheme?.toLowerCase() === "bearer" && token
        ? await deps.userIdFromToken(token)
        : null;
    if (!userId) return c.json({ error: "Sign in to continue." }, 401);
    c.set("userId", userId);
    await next();
  });

  app.get("/resume", async (c) => {
    const resume = await deps.loadResumeStatus(c.get("userId"));
    if (!resume) return c.json({ error: "No resume uploaded yet." }, 404);
    return c.json({
      id: resume.resumeId,
      parse_status: resume.status,
      ...(resume.status === "failed" ? { parse_error: resume.error } : {}),
      ...(resume.status === "ready"
        ? { gemini_profile: resume.profile }
        : {}),
    });
  });

  app.post("/profile/confirm", async (c) => {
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

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((err, c) => {
    console.error(`${c.req.method} ${c.req.path}:`, err);
    return c.json({ error: "Something went wrong. Please try again." }, 500);
  });

  return app;
}
