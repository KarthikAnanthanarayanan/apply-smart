import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertLocalConnections, isLocalUrl } from "../../../../database/env.js";

describe("isLocalUrl", () => {
  it("accepts 127.0.0.1 and localhost", () => {
    assert.equal(isLocalUrl("http://127.0.0.1:54321"), true);
    assert.equal(isLocalUrl("http://localhost:54321"), true);
    assert.equal(isLocalUrl("postgresql://postgres:postgres@127.0.0.1:54322/postgres"), true);
  });

  it("rejects any other host, a ?host= that overrides a local one, and anything unparsable", () => {
    assert.equal(isLocalUrl("https://abcd.supabase.co"), false);
    assert.equal(isLocalUrl("postgresql://u:p@aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres"), false);
    assert.equal(isLocalUrl("postgresql://u:p@127.0.0.1:54322/postgres?host=db.example.com"), false);
    assert.equal(isLocalUrl("http://127.0.0.1.example.com"), false);
    assert.equal(isLocalUrl("not a url"), false);
  });
});

describe("assertLocalConnections", () => {
  it("passes local and unset URLs", () => {
    assert.doesNotThrow(() => assertLocalConnections({ SUPABASE_URL: "http://127.0.0.1:54321" }));
  });

  it("names every URL that isn't local", () => {
    assert.throws(
      () => assertLocalConnections({ SUPABASE_URL: "https://abcd.supabase.co", DATABASE_URL: "postgresql://u@db.example.com/x" }),
      /Refusing to start: SUPABASE_URL and DATABASE_URL point somewhere other than 127\.0\.0\.1 or localhost/,
    );
  });
});
