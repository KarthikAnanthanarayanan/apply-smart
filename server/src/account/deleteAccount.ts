import { deleteAuthUser, deleteUserRows } from "../../../database/queries/account.js";
import { listResumeFiles, removeResumeFiles } from "../../../database/queries/resumes.js";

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
  // An upload from another tab can finish in between the steps above, storing a file and queueing its parse. With the
  // user gone no upload gets that far again, so one more sweep removes the last of them.
  const late = await store.listFiles(userId);
  if (late.length > 0) await store.removeFiles(late);
  await store.deleteQueuedJobs(userId);
}

// There's never anything in the queue for a user's title mapping to delete. It happens immediately, during the confirm request, and is finished by the time the user gets a response. The only queued work tied to a user is parsing and scoring, which is exactly what deleteQueuedJobs removes.

// Wrapper function object that gives above API fucntion access to many delete functions
export function databaseStore(
  deleteQueuedJobs: (userId: string) => Promise<void>,
): AccountStore {
  return {
    listFiles: listResumeFiles,
    removeFiles: removeResumeFiles,
    deleteQueuedJobs,
    deleteRows: deleteUserRows,
    deleteAuthUser,
  };
}
