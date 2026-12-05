// The built app (tests/perf/dist, from npm run perf:build) served as production serves it: compressed, its hashed assets
// cached for good, index.html revalidated. The visitor's API comes from fixtures made here (newest jobs, stats,
// logos), with the contract's caching, so the speed tests run without the API or the database.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";

const DIST = fileURLToPath(new URL("./dist/", import.meta.url));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain",
  ".xml": "application/xml",
};
const DAY = 24 * 60 * 60 * 1000;

const TITLES = [
  "Graduate Software Engineer",
  "Data Analyst Intern",
  "Registered Nurse, Surgical",
  "Junior Accountant",
  "Commercial Electrician",
  "Graduate Civil Engineer – Transport, Infrastructure and Major Projects (2027 Intake)",
  "IT Support Analyst",
  "Marketing Coordinator",
  "Retail Assistant",
  "Mechanical Engineering Intern",
];
const COMPANIES = [
  "Brightwater Bank",
  "Kestrel Data",
  "Harbourview Private Hospital",
  "Ledgerline",
  "Brightline Electrical",
  "The Commonwealth Scientific and Industrial Research Organisation",
  "Pinnacle Logistics",
  null,
  "Kmart Australia",
  "Southern Grid Energy",
];
const PLACES = ["Sydney NSW", "Melbourne VIC +3", "Brisbane QLD", "Perth WA +12", "Remote (Australia)", null, "Queensland", "Adelaide SA"];
const PAYS = ["$78k–$85k", "$95k", null, "Up to $120k", "$32.50–$40/hr", null, "From $90k", "$650/day"];
const TYPES_ = ["graduate", "internship", "full_time", "part_time", "contract", "casual", null];
const MODES = ["hybrid", "on_site", "remote", null];

function jobs(origin) {
  const now = Date.parse("2026-12-05T00:00:00Z");
  return Array.from({ length: 240 }, (_, i) => {
    const place = PLACES[i % PLACES.length];
    return {
      jobId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      title: TITLES[i % TITLES.length],
      company: COMPANIES[i % COMPANIES.length],
      city: place?.split(" ")[0] ?? null,
      state: null,
      location: place,
      pay: PAYS[i % PAYS.length],
      logoUrl: i % 3 === 2 ? null : `${origin}/logos/${i + 1}.svg`,
      applyUrl: `https://example.com/careers/${i + 1}`,
      workMode: MODES[i % MODES.length],
      employmentType: TYPES_[i % TYPES_.length],
      postedAt: new Date(now - Math.floor(i / 8) * DAY).toISOString(),
      isFresh: i < 20,
      listing: i % 11 === 0,
    };
  });
}

function logo(n) {
  const hue = (n * 67) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#fff"/><rect x="18" y="18" width="60" height="60" rx="14" fill="hsl(${hue} 60% 45%)"/></svg>`;
}

function send(req, res, status, type, body, cache) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const accept = req.headers["accept-encoding"] ?? "";
  const headers = { "content-type": type, "cache-control": cache, vary: "accept-encoding" };
  let out = buf;
  if (/^(text|application)\/|svg/.test(type) && buf.length > 512) {
    if (accept.includes("br")) [out, headers["content-encoding"]] = [brotliCompressSync(buf), "br"];
    else if (accept.includes("gzip")) [out, headers["content-encoding"]] = [gzipSync(buf), "gzip"];
  }
  res.writeHead(status, headers).end(out);
}

export function startServer(port = Number(process.env.PERF_PORT ?? 5183)) {
  const origin = `http://127.0.0.1:${port}`;
  const all = jobs(origin);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", origin);
    const path = url.pathname;
    if (path === "/api/v1/stats")
      return send(req, res, 200, "application/json", JSON.stringify({ jobs: 14774, employers: 1132 }), "public, max-age=60");
    if (path === "/api/v1/jobs") {
      const words = (url.searchParams.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const list = all.filter((j) => words.every((w) => `${j.title} ${j.company ?? ""}`.toLowerCase().includes(w)));
      const limit = Math.min(100, Number(url.searchParams.get("limit") ?? 30));
      const from = Number(url.searchParams.get("cursor") ?? 0);
      const body = {
        jobs: list.slice(from, from + limit),
        nextCursor: from + limit < list.length ? String(from + limit) : null,
        total: list.length,
      };
      return send(req, res, 200, "application/json", JSON.stringify(body), "public, max-age=60, stale-while-revalidate=600");
    }
    if (path.startsWith("/api/"))
      return send(req, res, 404, "application/json", JSON.stringify({ error: "Not in the speed tests' fixtures." }), "no-store");
    const n = /^\/logos\/(\d+)\.svg$/.exec(path);
    if (n) return send(req, res, 200, "image/svg+xml", logo(Number(n[1])), "public, max-age=31536000, immutable");
    const file = normalize(join(DIST, path === "/" ? "index.html" : path));
    const inside = file.startsWith(DIST) && extname(file);
    try {
      const body = await readFile(inside ? file : join(DIST, "index.html"));
      const cache = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
      return send(req, res, 200, TYPES[extname(inside ? file : ".html")] ?? "application/octet-stream", body, cache);
    } catch {
      return send(req, res, 404, "text/plain", "Not found", "no-store");
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, origin })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { origin } = await startServer();
  console.log(`Serving tests/perf/dist at ${origin}`);
}
