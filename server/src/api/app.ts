import { Hono } from "hono";
import { runOnDemand } from "../ai/llm/client/gate.js";
import { accountRoutes } from "./routes/account.js";
import { matchesRoutes } from "./routes/matches.js";
import { profileRoutes } from "./routes/profile.js";
import { resumeRoutes } from "./routes/resume.js";
import { publicRoutes } from "./routes/public.js";
import type { ApiDeps, ApiEnv, PublicDeps } from "./types.js";

export const API_PREFIX = "/api/v1";
const DEFAULT_PORT = 3001;

// Helper functions used to start the app.

export function readApiPort(raw: string | undefined): number {
  if (!raw?.trim()) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `API_PORT must be a port number from 1 to 65535, got "${raw}"`,
    );
  }
  return port;
}

// Constructor to create app

export function createApp(deps: ApiDeps & PublicDeps): Hono<ApiEnv> {
  // Hono is a library for defining a router with middleware (app just holds v1 whcih holds API)
  const app = new Hono<ApiEnv>();
  const v1 = new Hono<ApiEnv>();
  app.route(API_PREFIX, publicRoutes(deps));

  v1.use("*", async (c, next) => {
    // * says that for all route URLs coming in, run this auth middleware
    const [scheme, token] = (c.req.header("authorization") ?? "").split(" "); // scheme = type of auth (bearer = who holds the token), token = code used to see which user
    const userId =
      scheme?.toLowerCase() === "bearer" && token
        ? await deps.userIdFromToken(token) // check whether userId is valid (not nessasarily whether it belongs to this user or not)
        : null;
    if (!userId) return c.json({ error: "Sign in to continue." }, 401);
    c.set("userId", userId); // store userId
    deps.recordActivity(userId);
    // Stamp this on the localStorage of the initial API process which will pass in 10 and therefore kickstart stamping on other processes it fans out
    await runOnDemand(() => next());
  });

  for (const routes of [
    resumeRoutes,
    profileRoutes,
    matchesRoutes,
    accountRoutes,
  ])
    v1.route("/", routes(deps));
  app.route(API_PREFIX, v1); // register the route

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((err, c) => {
    console.error(`${c.req.method} ${c.req.path}:`, err);
    return c.json({ error: "Something went wrong. Please try again." }, 500);
  });

  return app;
}
