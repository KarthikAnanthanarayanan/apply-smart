// pg-boss's own tables, through its database (boss.getDb()).
interface BossDb {
  executeSql: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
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

// The user's job waiting in a queue (not yet started) takes the newest job's data instead, so the newest is the one run.
export async function replaceQueuedData(db: BossDb, queue: string, singletonKey: string, data: object): Promise<void> {
  await db.executeSql(`update pgboss.job set data = $3 where name = $1 and singleton_key = $2 and state = 'created'`, [
    queue,
    singletonKey,
    JSON.stringify(data),
  ]);
}

export async function countUnfinishedUserJobs(db: BossDb, queues: string[], userId: string): Promise<number> {
  const { rows } = await db.executeSql(
    `select count(*)::int as count from pgboss.job
     where name = any($1) and state in ('created', 'retry', 'active') and data->>'userId' = $2`,
    [queues, userId],
  );
  return (rows[0] as { count: number }).count;
}

// Whether the user's newest job in the queue failed its last attempt. False when they have none (pg-boss deletes
// finished jobs after a week).
export async function newestUserJobFailed(db: BossDb, queue: string, userId: string): Promise<boolean> {
  const { rows } = await db.executeSql(
    `select state from pgboss.job where name = $1 and data->>'userId' = $2 order by created_on desc limit 1`,
    [queue, userId],
  );
  return (rows[0] as { state: string } | undefined)?.state === "failed";
}
