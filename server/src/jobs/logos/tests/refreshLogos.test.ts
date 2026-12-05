import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import sharp from "sharp";
import type { LogoCompany, SavedLogo } from "../../../../../database/queries/logos.js";
import { refreshLogos, type Fetched, type LogoDeps } from "../refreshLogos.js";

let ICON: Buffer;
before(async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><circle cx="64" cy="64" r="40" fill="#d5002b"/></svg>';
  ICON = await sharp(Buffer.from(svg)).png().toBuffer();
});

type Site = Record<string, Fetched | (() => Fetched)>;
const page = (head: string): Fetched => ({ status: 200, body: Buffer.from(`<html><head>${head}</head></html>`) });
const NOT_FOUND: Fetched = { status: 404, body: Buffer.alloc(0) };

function company(over: Partial<LogoCompany> = {}): LogoCompany {
  return {
    company_id: "c1",
    name: "Westpac",
    company_board_id: "ebuu.fa.ap1/CX",
    hosts: [],
    logo_path: null,
    logo_fetched_at: null,
    ...over,
  };
}

function fakeDeps(site: Site, now = Date.parse("2026-12-05T00:00:00Z")) {
  const fetched: string[] = [];
  const saved: { logo: SavedLogo; previous: string | null }[] = [];
  const removed: string[] = [];
  const deps: LogoDeps = {
    fetch: async (url) => {
      fetched.push(url);
      const answer = site[url];
      if (!answer) return url.endsWith("/robots.txt") ? NOT_FOUND : null;
      return typeof answer === "function" ? answer() : answer;
    },
    saveLogo: async (logo, previous) => {
      saved.push({ logo, previous });
    },
    removeLogo: async (_companyId, path) => {
      removed.push(path);
    },
    now: () => now,
  };
  return { deps, fetched, saved, removed };
}

describe("refreshLogos", () => {
  it("takes the icon of the site the company's ads link to, following redirects", async () => {
    const { deps, saved } = fakeDeps({
      "https://westpac.com.au/": { status: 301, body: Buffer.alloc(0), location: "https://www.westpac.com.au/" },
      "https://www.westpac.com.au/": page('<title>Westpac</title><link rel="apple-touch-icon" href="/icons/apple.png">'),
      "https://www.westpac.com.au/icons/apple.png": () => ({ status: 200, body: ICON }),
    });
    const run = await refreshLogos(deps, [company({ hosts: ["ebuu.fa.ap1.oraclecloud.com", "www.westpac.com.au"] })]);
    assert.deepEqual(
      { ...run, errors: run.errors.length },
      { companies: 1, checked: 1, saved: 1, unchanged: 0, none: 0, removed: 0, errors: 0 },
    );
    assert.equal(saved[0]!.logo.source, "https://www.westpac.com.au/icons/apple.png");
    assert.match(saved[0]!.logo.path, /^c1\.[0-9a-f]{12}\.webp$/);
    assert.equal(saved[0]!.logo.width, 128);
  });

  it("never fetches what robots.txt disallows, at any hop of a redirect", async () => {
    const { deps, fetched, saved } = fakeDeps({
      "https://www.westpac.com.au/robots.txt": { status: 200, body: Buffer.from("User-agent: *\nDisallow: /icons/\n") },
      "https://www.westpac.com.au/": page(
        '<link rel="icon" href="/icons/a.png" sizes="192x192"><link rel="icon" href="/go" sizes="180x180">',
      ),
      "https://www.westpac.com.au/go": { status: 302, body: Buffer.alloc(0), location: "/icons/b.png" },
      "https://www.westpac.com.au/apple-touch-icon.png": () => ({ status: 200, body: ICON }),
    });
    await refreshLogos(deps, [company({ hosts: ["www.westpac.com.au"] })]);
    assert.ok(!fetched.some((url) => url.includes("/icons/")), fetched.join(" "));
    assert.equal(saved[0]!.logo.source, "https://www.westpac.com.au/apple-touch-icon.png");
  });

  it("fetches nothing from a site whose robots.txt fails", async () => {
    const { deps, fetched } = fakeDeps({
      "https://westpac.com.au/robots.txt": { status: 503, body: Buffer.alloc(0) },
      "https://www.westpac.com.au/robots.txt": { status: 503, body: Buffer.alloc(0) },
    });
    const run = await refreshLogos(deps, [company({ hosts: ["westpac.com.au"] })]);
    assert.equal(run.none, 1);
    assert.ok(
      fetched.filter((url) => url.includes("westpac.com.au")).every((url) => url.endsWith("/robots.txt")),
      fetched.join(" "),
    );
  });

  it("doesn't guess at other sites for a short name once its own site answered", async () => {
    const { deps, fetched, saved } = fakeDeps({
      "https://iconplc.com/": page("<title>ICON plc</title>"),
      "https://icon.com.au/": page('<title>ICON</title><link rel="icon" href="/i.png" sizes="128x128">'),
      "https://icon.com.au/i.png": () => ({ status: 200, body: ICON }),
    });
    const run = await refreshLogos(deps, [company({ name: "ICON", company_board_id: "icon.wd3/x", hosts: ["careers.iconplc.com"] })]);
    assert.equal(run.none, 1);
    assert.equal(saved.length, 0);
    assert.ok(!fetched.some((url) => url.includes("icon.com.au")));
  });

  it("takes a guessed site only when its home page names the company", async () => {
    const site: Site = {
      "https://estiahealth.com.au/": page('<title>Aged Care | Estia Health</title><link rel="icon" href="/e.png" sizes="192x192">'),
      "https://estiahealth.com.au/e.png": () => ({ status: 200, body: ICON }),
    };
    const named = fakeDeps(site);
    await refreshLogos(named.deps, [company({ name: "Estia Health", company_board_id: "estiahealth.wd105/x" })]);
    assert.equal(named.saved[0]!.logo.source, "https://estiahealth.com.au/e.png");

    const other = fakeDeps({
      ...site,
      "https://estiahealth.com.au/": page('<title>Domain for sale</title><link rel="icon" href="/e.png">'),
    });
    const run = await refreshLogos(other.deps, [company({ name: "Estia Health", company_board_id: "estiahealth.wd105/x" })]);
    assert.equal(run.none, 1);
  });

  it("skips a page too big to read whole only for images: a page's head is enough", async () => {
    const { deps, saved } = fakeDeps({
      "https://westpac.com.au/": {
        ...page('<link rel="icon" href="/big.png" sizes="512x512"><link rel="icon" href="/ok.png" sizes="256x256">'),
        truncated: true,
      },
      "https://westpac.com.au/big.png": { status: 200, body: Buffer.alloc(10), truncated: true },
      "https://westpac.com.au/ok.png": () => ({ status: 200, body: ICON }),
    });
    await refreshLogos(deps, [company({ hosts: ["westpac.com.au"] })]);
    assert.equal(saved[0]!.logo.source, "https://westpac.com.au/ok.png");
  });

  it("leaves a logo fetched in the last 25 days alone, and counts one that didn't change", async () => {
    const site: Site = {
      "https://westpac.com.au/": page('<link rel="icon" href="/a.png" sizes="128x128">'),
      "https://westpac.com.au/a.png": () => ({ status: 200, body: ICON }),
    };
    const first = fakeDeps(site);
    await refreshLogos(first.deps, [company({ hosts: ["westpac.com.au"] })]);
    const path = first.saved[0]!.logo.path;

    const recent = fakeDeps(site);
    const skipped = await refreshLogos(recent.deps, [
      company({ hosts: ["westpac.com.au"], logo_path: path, logo_fetched_at: "2026-11-20T00:00:00Z" }),
    ]);
    assert.deepEqual([skipped.checked, recent.fetched.length], [0, 0]);

    const monthly = fakeDeps(site);
    const run = await refreshLogos(monthly.deps, [
      company({ hosts: ["westpac.com.au"], logo_path: path, logo_fetched_at: "2026-11-01T00:00:00Z" }),
    ]);
    assert.deepEqual([run.unchanged, run.saved], [1, 0]);
    assert.equal(monthly.saved[0]!.previous, path);
  });

  it("takes a logo away when the company's site answers without a usable icon, and keeps it when the site can't be reached", async () => {
    const old = { hosts: ["westpac.com.au"], logo_path: "c1.old.webp", logo_fetched_at: "2026-10-01T00:00:00Z" };
    const gone = fakeDeps({
      "https://westpac.com.au/": page('<link rel="icon" href="/icon.png" sizes="512x512">'),
      "https://westpac.com.au/icon.png": { status: 301, body: Buffer.alloc(0), location: "/wp-includes/images/w-logo-blue-white-bg.png" },
      "https://westpac.com.au/wp-includes/images/w-logo-blue-white-bg.png": () => ({ status: 200, body: ICON }),
    });
    const run = await refreshLogos(gone.deps, [company(old)]);
    assert.deepEqual([run.none, run.removed, gone.removed], [1, 1, ["c1.old.webp"]]);

    const away = fakeDeps({});
    const kept = await refreshLogos(away.deps, [company(old)]);
    assert.deepEqual([kept.none, kept.removed, away.removed], [1, 0, []]);
  });

  it("never fetches from a private address, and records a company whose save failed", async () => {
    const { deps, fetched } = fakeDeps({
      "https://westpac.com.au/": { status: 302, body: Buffer.alloc(0), location: "http://localhost/admin" },
    });
    await refreshLogos(deps, [company({ hosts: ["westpac.com.au"] })]);
    assert.ok(!fetched.some((url) => url.includes("localhost")));

    const failing = fakeDeps({
      "https://westpac.com.au/": page('<link rel="icon" href="/a.png" sizes="128x128">'),
      "https://westpac.com.au/a.png": () => ({ status: 200, body: ICON }),
    });
    failing.deps.saveLogo = async () => {
      throw new Error("storage is down");
    };
    const run = await refreshLogos(failing.deps, [company({ hosts: ["westpac.com.au"] })]);
    assert.deepEqual(run.errors, ["Westpac: storage is down"]);
  });
});
