// Lighthouse's mobile run (simulated slow 4G and a 4x slower CPU), three times on a visitor's first visit to Jobs,
// against the built app and its fixtures (server.mjs). Prints the median of each measure and fails if any misses
// its budget. Uses Playwright's Chromium, so nothing else needs installing.
import { chromium } from "@playwright/test";
import * as chromeLauncher from "chrome-launcher";
import lighthouse from "lighthouse";
import { startServer } from "./server.mjs";

const RUNS = Number(process.env.LH_RUNS ?? 3);
const BUDGET = {
  "first-contentful-paint": 1500,
  interactive: 2500,
  "cumulative-layout-shift": 0.05,
};
const SHOWN = ["first-contentful-paint", "largest-contentful-paint", "interactive", "total-blocking-time", "cumulative-layout-shift"];

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const { server, origin } = await startServer();
const chrome = await chromeLauncher.launch({ chromePath: chromium.executablePath(), chromeFlags: ["--headless=new", "--no-first-run"] });
const runs = [];
try {
  for (let i = 0; i < RUNS; i++) {
    const result = await lighthouse(`${origin}/`, {
      port: chrome.port,
      output: "json",
      logLevel: "error",
      onlyCategories: ["performance"],
    });
    const audits = result.lhr.audits;
    runs.push(Object.fromEntries(SHOWN.map((id) => [id, audits[id].numericValue])));
  }
} finally {
  await chrome.kill();
  server.close();
}

let missed = false;
for (const id of SHOWN) {
  const value = median(runs.map((run) => run[id]));
  const budget = BUDGET[id];
  const ok = budget === undefined || value < budget;
  if (!ok) missed = true;
  const shown = id === "cumulative-layout-shift" ? value.toFixed(3) : `${Math.round(value)} ms`;
  const all = runs.map((run) => (id === "cumulative-layout-shift" ? run[id].toFixed(3) : Math.round(run[id]))).join(", ");
  console.log(
    `${ok ? "ok  " : "MISS"} ${id.padEnd(26)} ${shown.padStart(8)}${budget === undefined ? "" : `  (budget < ${budget})`}  runs: ${all}`,
  );
}
if (missed) {
  console.error("Lighthouse: a budget was missed.");
  process.exit(1);
}
