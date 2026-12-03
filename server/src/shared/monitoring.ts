// Errors go to Sentry when SENTRY_DSN is set; otherwise only to the console. Sentry is loaded only when it's used.

type Sentry = typeof import("@sentry/node");

let sentry: Sentry | null = null;

export async function startMonitoring(service: "api" | "worker"): Promise<void> {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return;
  sentry = await import("@sentry/node");
  sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || "production",
    serverName: service,
    // Stack traces only: request bodies, Gemini inputs and outputs, query data and local variables can hold resumes.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    tracesSampleRate: 0,
  });
}

export function reportError(err: unknown, where: string): void {
  sentry?.captureException(err, { tags: { where } });
}

export async function stopMonitoring(): Promise<void> {
  await sentry?.close(2000);
}
