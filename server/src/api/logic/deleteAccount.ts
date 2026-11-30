import type { PgBoss } from "pg-boss";
import { supabase } from "../../../../database/queries/client.js";
import { BUCKET } from "../../resumes/resumes.js";
import { PARSE_RESUME, SCORE_MATCHES } from "../../worker/queues.js";

const LIST_PAGE_SIZE = 100;

// Each kind of data a user has, so tests can run deleteAccount without Supabase or pg-boss.
export interface AccountStore {
  listFiles: (userId: string) => Promise<string[]>;
  removeFiles: (paths: string[]) => Promise<void>;
  deleteQueuedJobs: (userId: string) => Promise<void>;
  deleteRows: (userId: string) => Promise<void>;
  deleteAuthUser: (userId: string) => Promise<void>;
}

// Deletes everything about the user, then the user. Files go first, so a failure never leaves files without the rows
// that point at them; running it again after a failure finishes the job.
export async function deleteAccount(userId: string, store: AccountStore): Promise<void> {
  const files = await store.listFiles(userId);
  if (files.length > 0) await store.removeFiles(files);
  await store.deleteQueuedJobs(userId);
  await store.deleteRows(userId);
  await store.deleteAuthUser(userId);
  // An upload that landed meanwhile left a file behind; with the user gone, none can land after this.
  const late = await store.listFiles(userId);
  if (late.length > 0) await store.removeFiles(late);
}

export function databaseStore(boss: PgBoss): AccountStore {
  return {
    // The files the user's resumes point at, and anything else in their folder.
    listFiles: async (userId) => {
      const { data, error } = await supabase.from("resumes").select("file_path").eq("user_id", userId);
      if (error) throw new Error(`Could not load resumes: ${error.message}`);
      const paths = new Set(data.map((row) => row.file_path as string));
      for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
        const { data: files, error: listError } = await supabase.storage
          .from(BUCKET)
          .list(userId, { limit: LIST_PAGE_SIZE, offset });
        if (listError) throw new Error(`Could not list resume files: ${listError.message}`);
        for (const file of files) paths.add(`${userId}/${file.name}`);
        if (files.length < LIST_PAGE_SIZE) break;
      }
      return [...paths];
    },
    removeFiles: async (paths) => {
      const { error } = await supabase.storage.from(BUCKET).remove(paths);
      if (error) throw new Error(`Could not delete resume files: ${error.message}`);
    },
    // Jobs already running find the user's rows gone and do nothing.
    deleteQueuedJobs: async (userId) => {
      await boss
        .getDb()
        .executeSql(
          `delete from pgboss.job where name = any($1) and state in ('created', 'retry') and data->>'userId' = $2`,
          [[PARSE_RESUME, SCORE_MATCHES], userId],
        );
    },
    deleteRows: async (userId) => {
      for (const [table, column] of [
        ["job_matches", "user_id"],
        ["resumes", "user_id"],
        ["profiles", "id"],
      ] as const) {
        const { error } = await supabase.from(table).delete().eq(column, userId);
        if (error) throw new Error(`Could not delete ${table}: ${error.message}`);
      }
    },
    deleteAuthUser: async (userId) => {
      const { error } = await supabase.auth.admin.deleteUser(userId);
      if (error && error.status !== 404) throw new Error(`Could not delete the user: ${error.message}`);
    },
  };
}
