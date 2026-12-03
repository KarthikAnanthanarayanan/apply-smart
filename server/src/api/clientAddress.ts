import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { ApiEnv } from "./types.js";

// The address a request came from, for rate limits. With no proxy in front (hops 0), that's the connection's own
// address, since a client can put anything in X-Forwarded-For. Behind proxies, each one appends the address it was
// reached from, so the entry `hops` places from the end is the one the outermost trusted proxy saw.
export function addressReader(hops: number): (c: Context<ApiEnv>) => string {
  return (c) => {
    if (hops > 0) {
      const chain = (c.req.header("x-forwarded-for") ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const address = chain[chain.length - hops];
      if (address) return address;
    }
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
  };
}
