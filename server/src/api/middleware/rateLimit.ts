import type { Context, MiddlewareHandler } from "hono";
import type { ApiEnv } from "../types.js";

// Rate limit every user who runs on 1 API process
export function rateLimit({
  name,
  limit,
  windowMs,
  now = Date.now,
  pruneAt = 10_000,
  store: requests = new Map(), // userId -> request times in a window, oldest to newest reqs
  key = (c) => c.get("userId"),
}: {
  key?: (c: Context<ApiEnv>) => string;
  name: string;
  limit: number;
  windowMs: number;
  now?: () => number;
  pruneAt?: number;
  store?: Map<string, number[]>;
}): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const userId = key(c);
    const time = now();
    if (requests.size >= pruneAt && !requests.has(userId)) {
      for (const [user, times] of requests) if (times.at(-1)! <= time - windowMs) requests.delete(user);
    }
    const recent = (requests.get(userId) ?? []).filter((at) => at > time - windowMs);
    requests.set(userId, recent);
    if (recent.length >= limit) {
      const retryAfterSeconds = Math.ceil((recent[0]! + windowMs - time) / 1000);
      c.header("Retry-After", String(retryAfterSeconds));
      return c.json({ error: `Too many ${name} requests. Try again in ${retryAfterSeconds} seconds.` }, 429);
    }
    recent.push(time);
    await next();
  };
}
