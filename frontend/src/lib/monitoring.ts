// Browser errors go to Sentry when VITE_SENTRY_DSN is set. The SDK is loaded after the page, and only then.
export function startMonitoring(dsn: string | undefined, environment: string | undefined): void {
  if (!dsn?.trim()) return;
  void import("@sentry/browser").then((Sentry) =>
    Sentry.init({
      dsn: dsn.trim(),
      environment: environment?.trim() || "production",
      // Errors and their stack traces only: no user details, headers, bodies or search words.
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
      tracesSampleRate: 0,
    }),
  );
}
