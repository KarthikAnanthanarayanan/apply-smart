import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PgBoss } from "pg-boss";
import { QUEUE_SETTINGS, queueTaggingIfSyncsDone } from "./queues.js";

describe("QUEUE_SETTINGS", () => {
  it("gives every queue a heartbeat shorter than its expiry, so a dead worker's job is retried soon", () => {
    for (const [name, settings] of Object.entries(QUEUE_SETTINGS)) {
      assert.ok(settings.heartbeatSeconds, `${name} has no heartbeat`);
      assert.ok(settings.heartbeatSeconds >= 10, `${name}: pg-boss needs at least 10s`);
      assert.ok(settings.heartbeatSeconds < settings.expireInSeconds!, `${name}: heartbeat not shorter than expiry`);
    }
  });
});

// Two workers (two pg-boss instances) against the database, on throwaway queues that are deleted afterwards.
describe("queueTaggingIfSyncsDone", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const suffix = randomUUID().slice(0, 8);
  const sync = `test-sync-${suffix}`;
  const tag = `test-tag-${suffix}`;
  const bosses: PgBoss[] = [];

  before(async () => {
    for (let i = 0; i < 2; i++) {
      const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false });
      boss.on("error", () => {});
      await boss.start();
      bosses.push(boss);
    }
    // No retries, so a failed attempt is its last, as when the worker calls this after a failure.
    await bosses[0]!.createQueue(sync, { policy: "standard", retryLimit: 0 });
    await bosses[0]!.createQueue(tag, { policy: "exclusive" });
  });

  after(async () => {
    for (const queue of [sync, tag]) await bosses[0]!.deleteQueue(queue);
    for (const boss of bosses) await boss.stop({ graceful: false });
  });

  const tagJobs = async () =>
    ((await bosses[0]!.getDb().executeSql("select count(*)::int as n from pgboss.job where name = $1", [tag])).rows[0] as { n: number }).n;

  it("queues tagging once when the last two syncs finish together on different workers", async () => {
    await bosses[0]!.insert(sync, [{ data: {} }, { data: {} }]);
    // Each worker takes one job, so both are active before either finishes.
    const [[first], [second]] = [await bosses[0]!.fetch(sync), await bosses[1]!.fetch(sync)];
    assert.ok(first && second);
    await Promise.all([
      queueTaggingIfSyncsDone(bosses[0]!, { ...first, name: sync }, null, [sync], tag),
      queueTaggingIfSyncsDone(bosses[1]!, { ...second, name: sync }, new Error("board down"), [sync], tag),
    ]);
    assert.equal(await tagJobs(), 1);
  });

  it("waits while another sync is still running", async () => {
    await bosses[0]!.deleteAllJobs(tag);
    await bosses[0]!.insert(sync, [{ data: {} }, { data: {} }]);
    const [[first]] = [await bosses[0]!.fetch(sync)];
    assert.equal(await queueTaggingIfSyncsDone(bosses[0]!, { ...first!, name: sync }, null, [sync], tag), false);
    assert.equal(await tagJobs(), 0);
  });
});
