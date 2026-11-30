// pg-boss's own tables, through its database (boss.getDb()).
interface BossDb {
  executeSql: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
}

export async function deleteQueuedJobsForUser(
  db: BossDb,
  queues: string[],
  userId: string,
): Promise<void> {
  await db.executeSql(
    `delete from pgboss.job where name = any($1) and state in ('created', 'retry') and data->>'userId' = $2`,
    [queues, userId],
  );
}

export async function countUnfinishedJobs(
  db: BossDb,
  queues: string[],
  excludedIds: string[],
): Promise<number> {
  const { rows } = await db.executeSql(
    `select count(*)::int as count from pgboss.job
     where name = any($1) and state in ('created', 'retry', 'active') and not (id = any($2::uuid[]))`,
    [queues, excludedIds],
  );
  return (rows[0] as { count: number }).count;
}
