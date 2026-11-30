import { Hono } from "hono";
import { rateLimit } from "../middleware/rateLimit.js";
import type { ApiDeps, ApiEnv } from "../types.js";

//  Route for account specific info (now its just deleting an account but will add an export accoutn, managae notif settings endpoint)

export function accountRoutes(deps: ApiDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  const deleteRate = rateLimit({
    name: "delete",
    limit: 5,
    windowMs: 60 * 60_000,
  });

  routes.delete("/account", deleteRate, async (c) => {
    await deps.deleteAccount(c.get("userId"));
    return c.body(null, 204);
  });

  return routes;
}
