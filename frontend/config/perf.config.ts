import { defineConfig, devices } from "@playwright/test";

// The speed tests (tests/perf/timing.spec.ts) against the built app in tests/perf/dist, served by tests/perf/server.mjs:
// npm run perf.
const port = Number(process.env.PERF_PORT ?? 5183);

export default defineConfig({
  testDir: "../tests/perf",
  outputDir: "../test-results/perf",
  testMatch: "timing.spec.ts",
  timeout: 3 * 60 * 1000,
  workers: 1,
  reporter: [["list"]],
  use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${port}` },
  webServer: { command: "node tests/perf/server.mjs", cwd: "..", url: `http://127.0.0.1:${port}/`, reuseExistingServer: false },
});
