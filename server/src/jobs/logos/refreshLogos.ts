import { loadLogoCompanies, removeLogo, saveLogo, type LogoCompany, type SavedLogo } from "../../../../database/queries/logos.js";
import { errorMessage } from "../../shared/errors.js";
import { companyNames, domainFromAds, guessedDomains, pageNamesCompany } from "./companySite.js";
import { makeLogo } from "./logoImage.js";
import { isPublicHost } from "../web/politeFetch.js";
import { AGENT, robotsAllow, robotsRules } from "./robots.js";
import { iconsToTry, isBuilderIcon, manifestIcons, readHomePage, type HomePage } from "./siteIcons.js";

// Each company's logo, made from its own site's icon (companySite.ts finds the site, siteIcons.ts the icon, logoImage.ts
// makes it), fetched as robots.txt allows. Monthly; a logo stays when its site can't be reached, and a company whose
// site has no usable icon has no logo, so its card shows its initial.

const CONCURRENCY = 8;
const REFRESH_DAYS = 25; // a logo fetched more recently than this is left alone, so a rerun doesn't fetch it again
const TIMEOUT_MS = 10_000;
const MAX_PAGE_BYTES = 1_000_000; // a page's head is in its first megabyte
const MAX_ICON_BYTES = 1_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const USER_AGENT = `Mozilla/5.0 (compatible; ${AGENT}/1.0)`;

const MAX_REDIRECTS = 5;

// One request's answer; a redirect isn't followed (location says where it points), so robots.txt is checked at each hop.
export interface Fetched {
  status: number;
  body: Buffer; // at most the maxBytes asked for
  truncated?: boolean; // the answer was longer: a page's head is still there, an image is broken
  location?: string | null;
}

export interface LogoDeps {
  fetch: (url: string, maxBytes: number) => Promise<Fetched | null>;
  saveLogo: (logo: SavedLogo, previousPath: string | null) => Promise<void>;
  removeLogo: (companyId: string, path: string) => Promise<void>;
  now: () => number;
}

export const DEFAULT_DEPS: LogoDeps = { fetch: fetchOnce, saveLogo, removeLogo, now: Date.now };

export interface LogoRun {
  companies: number;
  checked: number;
  saved: number;
  unchanged: number;
  none: number;
  removed: number; // logos taken away: the company's site answered but no longer has a usable icon
  errors: string[];
}

export async function refreshLogos(deps: LogoDeps = DEFAULT_DEPS, companies?: LogoCompany[]): Promise<LogoRun> {
  const all = companies ?? (await loadLogoCompanies());
  const due = all.filter((company) => !company.logo_fetched_at || deps.now() - Date.parse(company.logo_fetched_at) > REFRESH_DAYS * DAY_MS);
  const run: LogoRun = { companies: all.length, checked: due.length, saved: 0, unchanged: 0, none: 0, removed: 0, errors: [] };
  const robots: Robots = new Map();
  let next = 0;
  const worker = async () => {
    while (next < due.length) {
      const company = due[next++]!;
      try {
        const { logo, reached } = await findLogo(company, deps, robots);
        if (!logo) {
          run.none++;
          if (reached && company.logo_path) {
            await deps.removeLogo(company.company_id, company.logo_path);
            run.removed++;
          }
        } else {
          await deps.saveLogo(logo, company.logo_path);
          if (logo.path === company.logo_path) run.unchanged++;
          else run.saved++;
        }
      } catch (err) {
        run.errors.push(`${company.name}: ${errorMessage(err)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return run;
}

type Robots = Map<string, Promise<ReturnType<typeof robotsRules> | null>>;

interface Answer {
  status: number;
  url: string; // where the redirects ended
  body: Buffer;
  truncated: boolean;
}

// A company's logo: the icon of the site its ads link to; else of a site named after the company, taken only when its
// home page names the company (companySite.ts). reached: one of the company's sites answered, so a logo it no longer
// has is gone, not just out of reach.
async function findLogo(company: LogoCompany, deps: LogoDeps, robots: Robots): Promise<{ logo: SavedLogo | null; reached: boolean }> {
  const names = companyNames(company.name, company.company_board_id);
  const get = (url: string, maxBytes: number) => politeGet(url, maxBytes, deps, robots);
  const read = new Set<string>(); // home pages read, by where they ended, so a site reached twice is read once
  const tried = new Set<string>();

  const homePage = async (domain: string): Promise<{ url: string; page: HomePage } | null> => {
    if (tried.has(domain)) return null;
    tried.add(domain);
    for (const home of [`https://${domain}/`, `https://www.${domain}/`]) {
      const res = await get(home, MAX_PAGE_BYTES);
      if (!res || res.status >= 400) continue;
      const origin = new URL(res.url).origin;
      if (read.has(origin)) return null;
      read.add(origin);
      return { url: res.url, page: readHomePage(res.body.toString("utf8"), res.url) };
    }
    return null;
  };

  const siteLogo = async ({ url, page }: { url: string; page: HomePage }): Promise<SavedLogo | null> => {
    const found = [...page.icons];
    if (page.manifest) {
      const manifest = await get(page.manifest, 200_000);
      if (manifest && manifest.status < 400 && !manifest.truncated) {
        try {
          found.push(...manifestIcons(JSON.parse(manifest.body.toString("utf8")), manifest.url));
        } catch {
          // a manifest that isn't JSON names no icons
        }
      }
    }
    for (const icon of iconsToTry(found, page.logos, url)) {
      const res = await get(icon, MAX_ICON_BYTES);
      // A redirect may lead to a site builder's own icon.
      if (!res || res.status >= 400 || res.truncated || res.body.length === 0 || isBuilderIcon(res.url)) continue;
      const logo = await makeLogo(res.body);
      if ("refused" in logo) continue;
      return {
        companyId: company.company_id,
        path: `${company.company_id}.${logo.hash}.webp`,
        source: res.url,
        width: logo.width,
        webp: logo.webp,
      };
    }
    return null;
  };

  const fromAds = domainFromAds(company.hosts, names);
  const adsSite = fromAds ? await homePage(fromAds) : null;
  if (adsSite) {
    const logo = await siteLogo(adsSite);
    if (logo) return { logo, reached: true };
  }
  for (const domain of guessedDomains(company.name, names, adsSite !== null)) {
    const site = await homePage(domain);
    if (site && pageNamesCompany(site.page.names, domain, names)) return { logo: await siteLogo(site), reached: true };
  }
  return { logo: null, reached: adsSite !== null };
}

// GET following redirects, each hop only to a public host and only where its robots.txt allows. robots.txt itself is
// read once a run per origin: unreachable or failing (5xx) disallows all, missing (4xx) allows all.
async function politeGet(url: string, maxBytes: number, deps: LogoDeps, robots: Robots): Promise<Answer | null> {
  let at = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = new URL(at);
    if (!/^https?:$/.test(target.protocol) || !isPublicHost(target.hostname)) return null;
    if (!robots.has(target.origin)) robots.set(target.origin, readRobots(target.origin, deps));
    const rules = await robots.get(target.origin)!;
    if (rules === null || !robotsAllow(rules, target.pathname + target.search)) return null;
    const res = await deps.fetch(at, maxBytes);
    if (!res) return null;
    if (res.status >= 300 && res.status < 400) {
      if (!res.location) return null;
      at = new URL(res.location, at).href;
      continue;
    }
    return { status: res.status, url: at, body: res.body, truncated: res.truncated ?? false };
  }
  return null;
}

async function readRobots(origin: string, deps: LogoDeps): Promise<ReturnType<typeof robotsRules> | null> {
  let at = `${origin}/robots.txt`;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = new URL(at);
    if (!/^https?:$/.test(target.protocol) || !isPublicHost(target.hostname)) return null;
    const res = await deps.fetch(at, 500_000);
    if (!res || res.status >= 500) return null;
    if (res.status >= 300 && res.status < 400) {
      if (!res.location) return [];
      at = new URL(res.location, at).href;
      continue;
    }
    return res.status >= 400 ? [] : robotsRules(res.body.toString("utf8"));
  }
  return [];
}

// One GET with a timeout, not following redirects, reading at most maxBytes of the body. null when it can't be reached.
async function fetchOnce(url: string, maxBytes: number): Promise<Fetched | null> {
  try {
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const chunks: Buffer[] = [];
    let size = 0;
    if (res.body) {
      for await (const chunk of res.body) {
        chunks.push(Buffer.from(chunk));
        size += chunk.length;
        if (size > maxBytes) break; // leaving the loop cancels the rest of the body
      }
    }
    const body = Buffer.concat(chunks);
    return {
      status: res.status,
      body: body.subarray(0, maxBytes),
      truncated: body.length > maxBytes,
      location: res.headers.get("location"),
    };
  } catch {
    return null;
  }
}
