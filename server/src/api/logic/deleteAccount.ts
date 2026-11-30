import type { PgBoss } from "pg-boss";
import { supabase } from "../../../../database/queries/client.js";
import { BUCKET } from "../../resumes/resumes.js";
import { PARSE_RESUME, SCORE_MATCHES } from "../../worker/queues.js";

const LIST_PAGE_SIZE = 100;

// All different query functions required to delete a user
export interface AccountStore {
  listFiles: (userId: string) => Promise<string[]>;
  removeFiles: (paths: string[]) => Promise<void>;
  deleteQueuedJobs: (userId: string) => Promise<void>;
  deleteRows: (userId: string) => Promise<void>;
  deleteAuthUser: (userId: string) => Promise<void>;
}

// Delete all user's info
export async function deleteAccount(
  userId: string,
  store: AccountStore,
): Promise<void> {
  const files = await store.listFiles(userId);
  if (files.length > 0) await store.removeFiles(files);
  await store.deleteQueuedJobs(userId);
  await store.deleteRows(userId);
  await store.deleteAuthUser(userId);
  const late = await store.listFiles(userId);
  if (late.length > 0) await store.removeFiles(late);
}

// There's never anything in the queue for a user's title mapping to delete. It happens immediately, during the confirm request, and is finished by the time the user gets a response. The only queued work tied to a user is parsing and scoring, which is exactly what deleteQueuedJobs removes.

// Wrapper function object that gives above API fucntion access to many delete functions
export function databaseStore(boss: PgBoss): AccountStore {
  return {
    // The files the user's resumes point at, and anything else in their folder so we can delete them
    listFiles: async (userId) => {
      const { data, error } = await supabase
        .from("resumes")
        .select("file_path")
        .eq("user_id", userId);
      if (error) throw new Error(`Could not load resumes: ${error.message}`);
      const paths = new Set(data.map((row) => row.file_path as string));
      for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
        const { data: files, error: listError } = await supabase.storage
          .from(BUCKET)
          .list(userId, { limit: LIST_PAGE_SIZE, offset });
        if (listError)
          throw new Error(`Could not list resume files: ${listError.message}`);
        for (const file of files) paths.add(`${userId}/${file.name}`);
        if (files.length < LIST_PAGE_SIZE) break;
      }
      return [...paths];
    },
    removeFiles: async (paths) => {
      const { error } = await supabase.storage.from(BUCKET).remove(paths);
      if (error)
        throw new Error(`Could not delete resume files: ${error.message}`);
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
        const { error } = await supabase
          .from(table)
          .delete()
          .eq(column, userId);
        if (error)
          throw new Error(`Could not delete ${table}: ${error.message}`);
      }
    },
    deleteAuthUser: async (userId) => {
      const { error } = await supabase.auth.admin.deleteUser(userId);
      if (error && error.status !== 404)
        throw new Error(`Could not delete the user: ${error.message}`);
    },
  };
}
