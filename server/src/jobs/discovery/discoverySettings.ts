import type { JobBoard } from "../boards/shared/http.js";

// For getting latest snapshot
export const CC_INDEXES_URL =
  "https://data.commoncrawl.org/cc-index/collections";

// What to search in common crawl. boardIdFrom reads the board id out of each captured URL.
export const SOURCES: { query: string; jobBoard: JobBoard }[] = [
  // Two different domains for greenhouse for each (normal vs EU)
  { query: "boards.greenhouse.io/*", jobBoard: "greenhouse" },
  { query: "job-boards.greenhouse.io/*", jobBoard: "greenhouse" },
  { query: "boards.eu.greenhouse.io/*", jobBoard: "greenhouse" },
  { query: "job-boards.eu.greenhouse.io/*", jobBoard: "greenhouse" },
  // Again, normal vs EU for lever
  { query: "jobs.lever.co/*", jobBoard: "lever" },
  { query: "jobs.eu.lever.co/*", jobBoard: "lever" },
  { query: "jobs.ashbyhq.com/*", jobBoard: "ashby" },
  { query: "apply.workable.com/*", jobBoard: "workable" },
  { query: "*.teamtailor.com", jobBoard: "teamtailor" },
  { query: "*.bamboohr.com", jobBoard: "bamboohr" },
  // SmartRecruiters' company careers pages; its other host, jobs.smartrecruiters.com, is single job ads
  { query: "careers.smartrecruiters.com/*", jobBoard: "smartrecruiters" },
  { query: "ats.rippling.com/*", jobBoard: "rippling" },
  { query: "clientapps.jobadder.com/*", jobBoard: "jobadder" },
  { query: "*.myworkdayjobs.com", jobBoard: "workday" },
];

// Ensure that incorrect subdomains are blocked (like help.bamboohr.com)
export const NON_COMPANY_SUBDOMAINS = new Set([
  "www",
  "app",
  "api",
  "cdn",
  "status",
  "support",
  "help",
  "docs",
  "career",
  "careers", // probably the vendor's own hiring board so don't include it
  "jobs",
  "marketplace",
  "partners",
  "community",
  "signup",
  "login",
  "assets",
  "static",
  "blog",
  "go",
  "info",
  "mail",
]);

// Ensure that wrong paths are blocked (like jobs.lever/static)
export const NON_COMPANY_SEGMENTS = new Set([
  "embed",
  "j",
  "api",
  "v0",
  "v1",
  "jobs",
  "job_board",
  "job-board",
  "static",
  "assets",
  "include",
  "js",
  "css",
  "images",
  "img",
  "fonts",
  "favicon.ico",
  "robots.txt",
  "sitemap",
  "sitemap.xml",
  "search",
  "login",
  "privacy",
  "terms",
]);
export const VALID_SEGMENT = /^[a-z0-9][a-z0-9 ._-]*$/;
export const FILE_EXTENSION =
  /\.(txt|xml|ico|js|css|map|png|jpe?g|gif|svg|webp|json|html?|php)$/;

export const PRIVATE_BOARD =
  /internal|confidential|referral|redeploy|displaced|employees-?only|non-?compet|non-?public|hidden|link-?only/i;

// Rate limits for discovering companies from CC
export const COMMON_CRAWL = {
  delayMs: 1_000,
  retryDelayMs: 5_000,
  maxAttempts: 5,
  timeoutMs: 120_000,
};
// Rate limits for verifying companies that include aus jobs only by talking to each job board itself
export const VERIFY = { delayMs: 1_000, retryPauseMs: 60_000 };
