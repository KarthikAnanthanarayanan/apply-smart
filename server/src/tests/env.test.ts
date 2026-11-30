import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readPositiveInt } from "../env.js";

describe("readPositiveInt", () => {
  it("reads a positive integer, and null when unset or blank", () => {
    process.env.TEST_SETTING = " 800 ";
    assert.equal(readPositiveInt("TEST_SETTING"), 800);
    process.env.TEST_SETTING = "";
    assert.equal(readPositiveInt("TEST_SETTING"), null);
    delete process.env.TEST_SETTING;
    assert.equal(readPositiveInt("TEST_SETTING"), null);
  });

  it("names the setting when its value isn't usable, instead of quietly using a default", () => {
    for (const raw of ["abc", "0", "-5", "2.5"]) {
      process.env.TEST_SETTING = raw;
      assert.throws(() => readPositiveInt("TEST_SETTING"), new RegExp(`TEST_SETTING must be a positive integer, got "${raw}"`));
    }
    delete process.env.TEST_SETTING;
  });
});
