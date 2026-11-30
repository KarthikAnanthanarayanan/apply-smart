import { Hono } from "hono";
import { accountRoutes } from "./routes/account.js";
import { matchesRoutes } from "./routes/matches.js";
import { profileRoutes } from "./routes/profile.js";
import { resumeRoutes } from "./routes/resume.js";
import type { ApiDeps, ApiEnv } from "./types.js";

export type { ApiDeps } from "./types.js";

export const API_PREFIX = "/api/v1";

export function createApp(deps: ApiDeps): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  const v1 = new Hono<ApiEnv>();

  // The user always comes from the verified token, never from the request.
  v1.use("*", async (c, next) => {
    const [scheme, token] = (c.req.header("authorization") ?? "").split(" ");
    const userId =
      scheme?.toLowerCase() === "bearer" && token
        ? await deps.userIdFromToken(token)
        : null;
    if (!userId) return c.json({ error: "Sign in to continue." }, 401);
    c.set("userId", userId);
    await next();
  });

  for (const routes of [resumeRoutes, profileRoutes, matchesRoutes, accountRoutes])
    v1.route("/", routes(deps));
  app.route(API_PREFIX, v1);

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((err, c) => {
    console.error(`${c.req.method} ${c.req.path}:`, err);
    return c.json({ error: "Something went wrong. Please try again." }, 500);
  });

  return app;
}
