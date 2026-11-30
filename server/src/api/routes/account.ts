import { Hono } from "hono";
import type { ApiDeps, ApiEnv } from "../types.js";

export function accountRoutes(deps: ApiDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.delete("/account", async (c) => {
    await deps.deleteAccount(c.get("userId"));
    return c.body(null, 204);
  });

  return routes;
}
