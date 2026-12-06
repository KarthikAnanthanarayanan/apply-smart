import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { requireEnv } from "../../shared/env.js";

// Supabase signs its access tokens with an ES256 key whose public half is SUPABASE_JWT_KEYS (the project's
// /auth/v1/.well-known/jwks.json), so a token is checked here without a request to Supabase Auth. A public key can
// only verify, never sign. A signed-out session's token stays valid until it expires (an hour at most).
type Jwks = Map<string, KeyObject>;

export function readJwks(raw = requireEnv("SUPABASE_JWT_KEYS")[0]): Jwks {
  const parsed = JSON.parse(raw) as { keys?: (JsonWebKey & { kid?: string })[] };
  const keys = new Map((parsed.keys ?? []).filter((jwk) => jwk.kid).map((jwk) => [jwk.kid!, createPublicKey({ key: jwk, format: "jwk" })]));
  if (keys.size === 0) throw new Error("SUPABASE_JWT_KEYS has no keys: set it to the JSON at <SUPABASE_URL>/auth/v1/.well-known/jwks.json");
  return keys;
}

const decode = (part: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

// The user a signed-in Supabase access token is for; null when it isn't one, isn't signed by a key of ours or has expired.
export async function userIdFromToken(token: string, keys: Jwks, now = Date.now()): Promise<string | null> {
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) return null;
  const head = decode(header);
  const claims = decode(payload);
  const key = typeof head?.kid === "string" ? keys.get(head.kid) : undefined;
  if (!key || head?.alg !== "ES256" || !claims) return null;
  const signed = verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  if (!signed) return null;
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) return null;
  if (claims.role !== "authenticated" || typeof claims.sub !== "string" || !claims.sub) return null;
  return claims.sub;
}
