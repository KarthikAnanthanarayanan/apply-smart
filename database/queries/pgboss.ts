// pg-boss's own tables, through its database (boss.getDb()).
interface BossDb {
  executeSql: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
}

export async function deleteQueuedJobsForUser(db: BossDb, queues: string[], userId: string): Promise<void> {
  await db.executeSql(`delete from pgboss.job where name = any($1) and state in ('created', 'retry') and data->>'userId' = $2`, [
    queues,
    userId,
  ]);
}

export async function countUnfinishedJobs(db: BossDb, queues: string[]): Promise<number> {
  const { rows } = await db.executeSql(
    `select count(*)::int as count from pgboss.job
     where name = any($1) and state in ('created', 'retry', 'active')`,
    [queues],
  );
  return (rows[0] as { count: number }).count;
}

export async function raiseQueuedPriority(db: BossDb, queue: string, singletonKey: string, priority: number): Promise<void> {
  await db.executeSql(
    `update pgboss.job set priority = $3
     where name = $1 and singleton_key = $2 and state in ('created', 'retry') and priority < $3`,
    [queue, singletonKey, priority],
  );
}

// Puts the queue's waiting job with this key back to start the given seconds from now.
export async function deferQueued(db: BossDb, queue: string, singletonKey: string, seconds: number): Promise<void> {
  await db.executeSql(
    `update pgboss.job set start_after = now() + make_interval(secs => $3)
     where name = $1 and singleton_key = $2 and state in ('created', 'retry')`,
    [queue, singletonKey, seconds],
  );
}

export async function countUnfinishedUserJobs(db: BossDb, queues: string[], userId: string): Promise<number> {
  const { rows } = await db.executeSql(
    `select count(*)::int as count from pgboss.job
     where name = any($1) and state in ('created', 'retry', 'active') and data->>'userId' = $2`,
    [queues, userId],
  );
  return (rows[0] as { count: number }).count;
}
