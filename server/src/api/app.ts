import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { runOnDemand } from "../ai/llm/client/gate.js";
import { accountRoutes } from "./routes/account.js";
import { matchesRoutes } from "./routes/matches.js";
import { profileRoutes } from "./routes/profile.js";
import { resumeRoutes } from "./routes/resume.js";
import { publicRoutes } from "./routes/public.js";
import { rateLimit } from "./middleware/rateLimit.js";
import type { ApiDeps, ApiEnv, PublicDeps } from "./types.js";

export const API_PREFIX = "/api/v1";
const DEFAULT_PORT = 3001;

// Helper functions used to start the app.

// The browser origins allowed to call the API from another origin, from CORS_ORIGINS: a comma-separated list such as
// "https://applysmart.com.au,https://www.applysmart.com.au". None when unset, so only same-origin pages can call it.
export function readCorsOrigins(raw: string | undefined): string[] {
  const origins = (raw ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  for (const origin of origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGINS must list origins such as https://example.com, got "${origin}"`);
    }
    if (url.origin !== origin) throw new Error(`CORS_ORIGINS must list origins such as https://example.com, got "${origin}"`);
  }
  return origins;
}

// How many proxies in front of the API append to X-Forwarded-For, from TRUSTED_PROXY_HOPS (default 0, none).
export function readProxyHops(raw: string | undefined): number {
  if (!raw?.trim()) return 0;
  const hops = Number(raw);
  if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
    throw new Error(`TRUSTED_PROXY_HOPS must be a whole number from 0 to 10, got "${raw}"`);
  }
  return hops;
}

export function readApiPort(raw: string | undefined): number {
  if (!raw?.trim()) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`API_PORT must be a port number from 1 to 65535, got "${raw}"`);
  }
  return port;
}

// Constructor to create app

interface AppOptions {
  corsOrigins?: string[];
  reportError?: (err: unknown, where: string) => void;
}

export function createApp(deps: ApiDeps & PublicDeps, { corsOrigins = [], reportError }: AppOptions = {}): Hono<ApiEnv> {
  // Hono is a library for defining a router with middleware (app just holds v1 whcih holds API)
  const app = new Hono<ApiEnv>();
  const v1 = new Hono<ApiEnv>();

  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      xFrameOptions: "DENY",
    }),
  );
  if (corsOrigins.length > 0) {
    app.use(
      `${API_PREFIX}/*`,
      cors({
        origin: corsOrigins,
        allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
        allowHeaders: ["Authorization", "Content-Type"],
        exposeHeaders: ["Retry-After"],
        maxAge: 600,
      }),
    );
  }

  // For load balancers and uptime checks: the process is up and answering.
  const health = () => new Response(JSON.stringify({ status: "ok" }), { headers: { "content-type": "application/json" } });
  app.get("/health", health);
  app.get(`${API_PREFIX}/health`, health);

  app.route(API_PREFIX, publicRoutes(deps));

  // Every signed-in route checks its token with Supabase, so cap requests per address before that, valid token or not.
  v1.use("*", rateLimit({ name: "API", limit: 600, windowMs: 60_000, key: (c) => deps.clientAddress(c) }));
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

  for (const routes of [resumeRoutes, profileRoutes, matchesRoutes, accountRoutes]) v1.route("/", routes(deps));
  app.route(API_PREFIX, v1); // register the route

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((err, c) => {
    console.error(`${c.req.method} ${c.req.path}:`, err);
    reportError?.(err, `${c.req.method} ${c.req.routePath}`);
    return c.json({ error: "Something went wrong. Please try again." }, 500);
  });

  return app;
}
