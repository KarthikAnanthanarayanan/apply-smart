import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isBusy } from "../discoverCompanies.js";

describe("isBusy", () => {
  it("retries Common Crawl's rate limiting and server errors, not other failures", () => {
    assert.equal(isBusy(429), true);
    assert.equal(isBusy(503), true);
    assert.equal(isBusy(500), true);
    assert.equal(isBusy(404), false);
    assert.equal(isBusy(416), false);
  });
});
