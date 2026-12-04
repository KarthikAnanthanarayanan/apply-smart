import { viewFromHash, type View } from "../../lib/router";
import { readStored, STORAGE_KEYS, writeStored } from "../../lib/storage";
import type { Draft } from "../profile/draft";

// Where someone was when they left for Google or Microsoft, and what they were doing, so the page can carry on when
// they come back. It's kept for the tab (sessionStorage); a resume they chose waits in the browser's IndexedDB,
// which holds files too big for sessionStorage.
export interface SignInReturn {
  view: View;
  draft: Draft;
  pending: "file" | "basics" | null; // a resume to upload, or the basics to save as their profile
  returning: boolean; // opened from the header's Log in
}

const STALE_MS = 30 * 60 * 1000;
const DB = "applysmart";
const STORE = "pending";
const RESUME = "resume";

export async function saveSignInReturn(back: SignInReturn, file: File | null): Promise<void> {
  const stashed = file ? await stash(file) : false;
  const pending = back.pending === "file" && !stashed ? null : back.pending;
  writeStored("session", STORAGE_KEYS.signInReturn, JSON.stringify({ ...back, pending, at: Date.now() }));
}

// The saved return, once: it's removed as it's read. A resume is fetched by takeStashedResume.
export function takeSignInReturn(now = Date.now()): SignInReturn | null {
  const text = readStored("session", STORAGE_KEYS.signInReturn);
  if (text === null) return null;
  writeStored("session", STORAGE_KEYS.signInReturn, null);
  try {
    const back = JSON.parse(text) as Partial<SignInReturn> & { at?: unknown };
    if (typeof back.at !== "number" || now - back.at > STALE_MS) return null;
    if (typeof back.draft !== "object" || back.draft === null || !Array.isArray(back.draft.roles)) return null;
    return {
      view: viewFromHash(`#${String(back.view)}`),
      draft: back.draft,
      pending: back.pending === "file" || back.pending === "basics" ? back.pending : null,
      returning: back.returning === true,
    };
  } catch {
    return null;
  }
}

export function forgetSignInReturn(): void {
  writeStored("session", STORAGE_KEYS.signInReturn, null);
  void takeStashedResume();
}

function withStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = use(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.transaction?.addEventListener("complete", () => db.close());
    };
  });
}

async function stash(file: File): Promise<boolean> {
  try {
    await withStore("readwrite", (store) => store.put(file, RESUME));
    return true;
  } catch {
    return false;
  }
}

// The resume chosen before signing in, removed from the browser as it's read; null if there isn't one.
export async function takeStashedResume(): Promise<File | null> {
  try {
    const file = await withStore<unknown>("readonly", (store) => store.get(RESUME));
    await withStore("readwrite", (store) => store.delete(RESUME));
    return file instanceof File ? file : null;
  } catch {
    return null;
  }
}
