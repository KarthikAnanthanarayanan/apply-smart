import { loadLogoCompanies, saveLogo, type LogoCompany, type SavedLogo } from "../../../../database/queries/logos.js";
import { errorMessage } from "../../shared/errors.js";
import { companyNames, domainFromAds, guessedDomains, pageNamesCompany } from "./companySite.js";
import { makeLogo } from "./logoImage.js";
import { AGENT, robotsAllow, robotsRules } from "./robots.js";
import { iconsToTry, manifestIcons, readHomePage } from "./siteIcons.js";

// Each company's logo, made from its own site's icon (companySite.ts finds the site, siteIcons.ts the icon, logoImage.ts
// makes it), fetched as robots.txt allows. Monthly; a logo stays when its site can't be reached, and a company with no
// usable icon has no logo, so its card shows its initial.

const CONCURRENCY = 8;
const REFRESH_DAYS = 25; // a logo fetched more recently than this is left alone, so a rerun doesn't fetch it again
const TIMEOUT_MS = 10_000;
const MAX_PAGE_BYTES = 1_000_000;
const MAX_ICON_BYTES = 1_000_000;
const MAX_ICONS = 6; // icons tried on one site
const DAY_MS = 24 * 60 * 60 * 1000;
const USER_AGENT = `Mozilla/5.0 (compatible; ${AGENT}/1.0)`;

interface Fetched {
  status: number;
  url: string;
  body: Buffer;
}

export interface LogoDeps {
  fetch: (url: string, maxBytes: number) => Promise<Fetched | null>;
  saveLogo: (logo: SavedLogo, previousPath: string | null) => Promise<void>;
  now: () => number;
}

export const DEFAULT_DEPS: LogoDeps = { fetch: fetchLimited, saveLogo, now: Date.now };

export interface LogoRun {
  companies: number;
  checked: number;
  saved: number;
  unchanged: number;
  none: number;
  errors: string[];
}

export async function refreshLogos(deps: LogoDeps = DEFAULT_DEPS, companies?: LogoCompany[]): Promise<LogoRun> {
  const all = companies ?? (await loadLogoCompanies());
  const due = all.filter((company) => !company.logo_fetched_at || deps.now() - Date.parse(company.logo_fetched_at) > REFRESH_DAYS * DAY_MS);
  const run: LogoRun = { companies: all.length, checked: due.length, saved: 0, unchanged: 0, none: 0, errors: [] };
  const robots = new Map<string, Promise<ReturnType<typeof robotsRules> | null>>();
  let next = 0;
  const worker = async () => {
    while (next < due.length) {
      const company = due[next++]!;
      try {
        const logo = await findLogo(company, deps, robots);
        if (!logo) run.none++;
        else {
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

async function findLogo(
  company: LogoCompany,
  deps: LogoDeps,
  robots: Map<string, Promise<ReturnType<typeof robotsRules> | null>>,
): Promise<SavedLogo | null> {
  const names = companyNames(company.name, company.company_board_id);
  const fromAds = domainFromAds(company.hosts, names);
  const domains = [...(fromAds ? [{ domain: fromAds, named: true }] : []), ...guessedDomains(company.name, names).map((domain) => ({ domain, named: false }))];
  const seen = new Set<string>();

  // robots.txt per origin, once a run: unreachable or failing (5xx) disallows all, missing (4xx) allows all.
  const allowed = async (url: string): Promise<boolean> => {
    const { origin, pathname, search } = new URL(url);
    if (!robots.has(origin)) {
      robots.set(
        origin,
        deps.fetch(`${origin}/robots.txt`, 500_000).then((res) => {
          if (!res || res.status >= 500) return null;
          return res.status >= 400 ? [] : robotsRules(res.body.toString("utf8"));
        }),
      );
    }
    const rules = await robots.get(origin)!;
    return rules !== null && robotsAllow(rules, pathname + search);
  };

  for (const { domain, named } of domains) {
    if (seen.has(domain)) continue;
    seen.add(domain);
    for (const home of [`https://${domain}/`, `https://www.${domain}/`]) {
      if (!(await allowed(home))) continue;
      const page = await deps.fetch(home, MAX_PAGE_BYTES);
      if (!page || page.status >= 400) continue;
      const read = readHomePage(page.body.toString("utf8"), page.url);
      if (!named && !pageNamesCompany(read.names, domain, names)) break;
      const found = [...read.icons];
      if (read.manifest && (await allowed(read.manifest))) {
        const manifest = await deps.fetch(read.manifest, 200_000);
        if (manifest && manifest.status < 400) {
          try {
            found.push(...manifestIcons(JSON.parse(manifest.body.toString("utf8")), manifest.url));
          } catch {
            // a manifest that isn't JSON names no icons
          }
        }
      }
      for (const icon of iconsToTry(found, page.url).slice(0, MAX_ICONS)) {
        if (!(await allowed(icon))) continue;
        const res = await deps.fetch(icon, MAX_ICON_BYTES);
        if (!res || res.status >= 400 || res.body.length === 0) continue;
        const logo = await makeLogo(res.body);
        if ("refused" in logo) continue;
        return { companyId: company.company_id, path: `${company.company_id}.${logo.hash}.webp`, source: res.url, width: logo.width, webp: logo.webp };
      }
      break; // the site answered: its icons were all tried
    }
  }
  return null;
}

// GET with a timeout, following redirects, and giving up on a body larger than maxBytes. null when it can't be reached.
async function fetchLimited(url: string, maxBytes: number): Promise<Fetched | null> {
  try {
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const chunks: Buffer[] = [];
    let size = 0;
    if (res.body) {
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > maxBytes) return null; // leaving the loop cancels the rest of the body
        chunks.push(Buffer.from(chunk));
      }
    }
    return { status: res.status, url: res.url || url, body: Buffer.concat(chunks) };
  } catch {
    return null;
  }
}
