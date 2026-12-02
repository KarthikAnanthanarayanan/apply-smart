type Kind = "local" | "session";

export const STORAGE_KEYS = {
  afterSignIn: "applysmart:afterSignIn",
  barClosed: "applysmart:barClosed",
  seen: "applysmart:seen",
  resumeName: (userId: string) => `applysmart:resumeName:${userId}`,
};

function storageFor(kind: Kind): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readStored(kind: Kind, key: string): string | null {
  try {
    return storageFor(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStored(kind: Kind, key: string, value: string | null): void {
  try {
    const storage = storageFor(kind);
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    return;
  }
}
