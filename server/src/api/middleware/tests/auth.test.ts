import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, it } from "node:test";
import { readJwks, userIdFromToken } from "../auth.js";

const NOW = Date.parse("2026-12-06T00:00:00Z");
const pair = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
const ours = pair();
const theirs = pair();
const keys = readJwks(JSON.stringify({ keys: [{ ...ours.publicKey.export({ format: "jwk" }), kid: "k1", alg: "ES256" }] }));

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(claims: object, { kid = "k1", key = ours.privateKey, alg = "ES256" } = {}): string {
  const signed = `${part({ alg, kid, typ: "JWT" })}.${part(claims)}`;
  return `${signed}.${sign("sha256", Buffer.from(signed), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
const VALID = { sub: "alice", role: "authenticated", exp: NOW / 1000 + 3600 };

describe("userIdFromToken", () => {
  it("returns the user of a token signed with Supabase's key, without asking Supabase", async () => {
    assert.equal(await userIdFromToken(token(VALID), keys, NOW), "alice");
  });

  it("returns null for a token signed with another key, of an unknown key id, tampered with or not a JWT", async () => {
    assert.equal(await userIdFromToken(token(VALID, { key: theirs.privateKey }), keys, NOW), null);
    assert.equal(await userIdFromToken(token(VALID, { kid: "k2" }), keys, NOW), null);
    const [h, , s] = token(VALID).split(".");
    assert.equal(await userIdFromToken(`${h}.${part({ ...VALID, sub: "mallory" })}.${s}`, keys, NOW), null);
    assert.equal(await userIdFromToken("not-a-jwt", keys, NOW), null);
  });

  it("returns null for an expired token, or one that isn't a signed-in user's", async () => {
    assert.equal(await userIdFromToken(token({ ...VALID, exp: NOW / 1000 - 1 }), keys, NOW), null);
    assert.equal(await userIdFromToken(token({ ...VALID, role: "anon" }), keys, NOW), null);
    assert.equal(await userIdFromToken(token({ role: "authenticated", exp: VALID.exp }), keys, NOW), null);
  });

  it("refuses a key set with no keys", () => {
    assert.throws(() => readJwks('{"keys":[]}'), /no keys/);
  });
});
