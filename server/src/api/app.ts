import { Hono } from "hono";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { runOnDemand } from "../ai/llm/client/gate.js";
import { matchesRoutes } from "./routes/matches.js";
import { profileRoutes } from "./routes/profile.js";
import { resumeRoutes } from "./routes/resume.js";
import { publicRoutes } from "./routes/public.js";
import { rateLimit } from "./middleware/rateLimit.js";
import type { ApiDeps, ApiEnv, PublicDeps } from "./types.js";

export const API_PREFIX = "/api/v1";

// The browser origins allowed to call the API from another origin, from CORS_ORIGINS: a comma-separated list such as
// "https://applyahead.com.au,https://www.applyahead.com.au". None when unset, so only same-origin pages can call it.
export function readCorsOrigins(raw: string | undefined): string[] {
  const origins = (raw ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  for (const origin of origins) {
    if (URL.parse(origin)?.origin !== origin) {
      throw new Error(`CORS_ORIGINS must list origins such as https://example.com, got "${origin}"`);
    }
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
  if (!raw?.trim()) return 3001;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`API_PORT must be a port number from 1 to 65535, got "${raw}"`);
  }
  return port;
}

export function createApp(deps: ApiDeps & PublicDeps, { corsOrigins = [] }: { corsOrigins?: string[] } = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  const v1 = new Hono<ApiEnv>();

  // JSON shrinks about five times gzipped: the feed's first page is 14 KB, 3 KB sent.
  app.use(`${API_PREFIX}/*`, compress());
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

  app.route(API_PREFIX, publicRoutes(deps));

  // Every signed-in route checks its token with Supabase, so cap requests per address before that, valid token or not.
  v1.use("*", rateLimit({ name: "API", limit: 600, windowMs: 60_000, key: (c) => deps.clientAddress(c) }));
  v1.use("*", async (c, next) => {
    const [scheme, token] = (c.req.header("authorization") ?? "").split(" ");
    const userId = scheme?.toLowerCase() === "bearer" && token ? await deps.userIdFromToken(token) : null;
    if (!userId) return c.json({ error: "Sign in to continue." }, 401);
    c.set("userId", userId);
    // The request's Gemini embedding calls wait in the users' line, ahead of nightly work (gate.ts).
    await runOnDemand(() => next());
  });

  for (const routes of [resumeRoutes, profileRoutes, matchesRoutes]) v1.route("/", routes(deps));
  app.route(API_PREFIX, v1);

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((err, c) => {
    console.error(`${c.req.method} ${c.req.path}:`, err);
    return c.json({ error: "Something went wrong. Please try again." }, 500);
  });

  return app;
}
