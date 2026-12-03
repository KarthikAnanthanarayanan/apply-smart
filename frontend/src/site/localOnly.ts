// Outside --mode production the frontend, and the e2e tests that drive it, may only talk to the local Supabase and the
// local API. The Vite config and the e2e setup call this before anything connects; it mirrors database/env.ts.

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

export function isLocalUrl(value: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(value.trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
}

// Names each setting that's set and not local, plus any in `required` that's unset, and throws naming them all.
export function assertLocalUrls(
  settings: Record<string, string | undefined>,
  { required = [], context }: { required?: string[]; context: string },
): void {
  const problems: string[] = [];
  for (const [name, value] of Object.entries(settings)) {
    if (!value?.trim()) {
      if (required.includes(name)) problems.push(`${name} isn't set`);
    } else if (!isLocalUrl(value)) {
      problems.push(`${name} is ${value.trim()}`);
    }
  }
  if (problems.length === 0) return;
  throw new Error(
    `Refusing to start ${context}: ${problems.join("; ")}. Outside --mode production only 127.0.0.1 or localhost may be ` +
      "used: point it at the local stack in the .env.local it came from (or unset it in your shell). Only --mode " +
      "production may use the production URL.",
  );
}
