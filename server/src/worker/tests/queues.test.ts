import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QUEUE_SETTINGS } from "../queues.js";

describe("QUEUE_SETTINGS", () => {
  it("gives every queue a heartbeat shorter than its expiry, so a dead worker's job is retried soon", () => {
    for (const [name, settings] of Object.entries(QUEUE_SETTINGS)) {
      assert.ok(settings.heartbeatSeconds, `${name} has no heartbeat`);
      assert.ok(settings.heartbeatSeconds >= 10, `${name}: pg-boss needs at least 10s`);
      assert.ok(settings.heartbeatSeconds < settings.expireInSeconds!, `${name}: heartbeat not shorter than expiry`);
    }
  });
});
