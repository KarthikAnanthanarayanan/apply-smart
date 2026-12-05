import { defineConfig, devices } from "@playwright/test";

// The speed tests (perf/timing.spec.ts) against the built app in perf/dist, served by perf/server.mjs: npm run perf.
const port = Number(process.env.PERF_PORT ?? 5183);

export default defineConfig({
  testDir: "../perf",
  outputDir: "../test-results/perf",
  testMatch: "timing.spec.ts",
  timeout: 3 * 60 * 1000,
  workers: 1,
  reporter: [["list"]],
  use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${port}` },
  webServer: { command: "node perf/server.mjs", cwd: "..", url: `http://127.0.0.1:${port}/`, reuseExistingServer: false },
});
