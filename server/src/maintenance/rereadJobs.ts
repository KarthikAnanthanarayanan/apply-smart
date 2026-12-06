import "../../../database/env.js";
import { embedJobSummaries, embedTitles } from "../ai/embeddings/embeddings.js";
import { changesOnRereading, type SavedJob } from "../jobs/ingest/jobContent.js";
import { closeDatabasePool, query } from "../shared/database.js";

// Reads every saved job again with the current rules (jobContent.ts: readFromTitleAndAd: its facts, summary and title)
// and saves what changed, then embeds the summaries and titles that changed. For a change to those rules that
// shouldn't wait for each job's board to change: the nightly sync only saves a job again when what's fetched changes
// (or READ_VERSION does). A job's cleaned ad isn't read again: it needs every ad its employer has open now, which only a
// sync has. By hand: APP_ENV=production npm run reread.

const PAGE = 500;

async function rereadJobs(): Promise<{ read: number; changed: number }> {
  let after = "00000000-0000-0000-0000-000000000000";
  let read = 0;
  let changed = 0;
  for (;;) {
    const { rows } = await query<SavedJob>("select id, title, employment_type, raw_data from jobs where id > $1 order by id limit $2", [
      after,
      PAGE,
    ]);
    if (rows.length === 0) break;
    after = rows.at(-1)!.id;
    read += rows.length;
    const updates = rows.flatMap((job) => {
      const changes = changesOnRereading(job);
      return changes ? [{ id: job.id, changes }] : [];
    });
    if (updates.length > 0) {
      await query(
        `update jobs j set raw_data = j.raw_data || u.changes
         from unnest($1::uuid[], $2::jsonb[]) as u (id, changes) where j.id = u.id`,
        [updates.map((u) => u.id), updates.map((u) => JSON.stringify(u.changes))],
      );
      changed += updates.length;
    }
  }
  return { read, changed };
}

try {
  const { read, changed } = await rereadJobs();
  console.log(`Read ${read} jobs again; ${changed} changed`);
  const summaries = await embedJobSummaries();
  console.log(`Embedded ${summaries.embedded}/${summaries.missing} job summaries, for ${summaries.jobs} jobs`);
  const titles = await embedTitles(null);
  console.log(`Embedded ${titles.embedded} job titles`);
  const errors = [...summaries.errors, ...titles.errors];
  if (errors.length > 0) throw new Error(errors.join("\n"));
} finally {
  await closeDatabasePool();
}
