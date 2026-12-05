import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { robotsAllow, robotsRules } from "../robots.js";

describe("robotsRules", () => {
  it("uses the * group when no group names our agent", () => {
    const rules = robotsRules("User-agent: Googlebot\nDisallow:\n\nUser-agent: *\nDisallow: /private\n");
    assert.equal(robotsAllow(rules, "/private/x"), false);
    assert.equal(robotsAllow(rules, "/favicon.ico"), true);
  });

  it("uses only our own group when there is one, matched by the whole name", () => {
    const text = "User-agent: *\nDisallow: /\n\nUser-agent: ApplySmartLogos\nAllow: /\n";
    assert.equal(robotsAllow(robotsRules(text), "/"), true);
    const partial = "User-agent: Logos\nAllow: /\n\nUser-agent: *\nDisallow: /\n";
    assert.equal(robotsAllow(robotsRules(partial), "/"), false);
  });

  it("shares rules among agent lines in a row", () => {
    const rules = robotsRules("User-agent: GPTBot\nUser-agent: *\nDisallow: /\n");
    assert.equal(robotsAllow(rules, "/apple-touch-icon.png"), false);
  });

  it("ignores comments and empty Disallow lines", () => {
    const rules = robotsRules("# hi\nUser-agent: * # everyone\nDisallow:\n");
    assert.equal(robotsAllow(rules, "/anything"), true);
  });
});

describe("robotsAllow", () => {
  it("lets the longest matching rule decide, Allow winning a tie", () => {
    const rules = robotsRules("User-agent: *\nDisallow: /media/\nAllow: /media/icons/\nDisallow: /x\nAllow: /x\n");
    assert.equal(robotsAllow(rules, "/media/photo.png"), false);
    assert.equal(robotsAllow(rules, "/media/icons/a.png"), true);
    assert.equal(robotsAllow(rules, "/x"), true);
  });

  it("reads * as any run of characters and $ as the end", () => {
    const rules = robotsRules("User-agent: *\nDisallow: /*.ico$\nDisallow: /*?\n");
    assert.equal(robotsAllow(rules, "/favicon.ico"), false);
    assert.equal(robotsAllow(rules, "/favicon.ico.png"), true);
    assert.equal(robotsAllow(rules, "/icon.png?size=192"), false);
  });

  it("allows everything with no rules", () => {
    assert.equal(robotsAllow([], "/"), true);
  });
});
