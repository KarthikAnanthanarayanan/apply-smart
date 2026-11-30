import type { MiddlewareHandler } from "hono";
import type { ApiEnv } from "../types.js";

// Rate limit every user who runs on 1 API process
export function rateLimit({
  name,
  limit,
  windowMs,
  now = Date.now,
}: {
  name: string;
  limit: number;
  windowMs: number;
  now?: () => number;
}): MiddlewareHandler<ApiEnv> {
  const requests = new Map<string, number[]>(); // userId -> request times in a window, oldest to newest reqs
  return async (c, next) => {
    const userId = c.get("userId");
    const time = now();
    const recent = (requests.get(userId) ?? []).filter(
      (at) => at > time - windowMs,
    );
    if (recent.length >= limit) {
      requests.set(userId, recent);
      const retryAfterSeconds = Math.ceil(
        (recent[0]! + windowMs - time) / 1000,
      );
      c.header("Retry-After", String(retryAfterSeconds));
      return c.json(
        {
          error: `Too many ${name} requests. Try again in ${retryAfterSeconds} seconds.`,
        },
        429,
      );
    }
    recent.push(time);
    requests.set(userId, recent);
    await next();
  };
}
