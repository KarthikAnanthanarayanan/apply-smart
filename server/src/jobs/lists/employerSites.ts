import { boardOf } from "../discovery/discoverCompanies.js";
import type { JobBoard } from "../boards/shared/http.js";
import { cleanText } from "../boards/githubList.js";
import { elements, firstInner } from "../boards/shared/html.js";
import { employerKey, nameSimilarity, nameSlugs } from "./fuzzy.js";
import { politeGet, robotsFile, type PoliteResult } from "./politeFetch.js";
import { isEmployerHost } from "./verifyAd.js";

// Finding an employer's own site, careers pages and job boards from nothing but its name.

export type Get = (url: string) => Promise<PoliteResult>;
const html: Get = (url) => politeGet(url, { accept: "text/html,application/xhtml+xml" });
// A guessed domain mostly doesn't exist or isn't the employer's: one quick try each.
const guess: Get = (url) => politeGet(url, { accept: "text/html,application/xhtml+xml", timeoutMs: 10_000, retries: 1 });

export interface Link {
  url: string;
  text: string;
}

export interface EmployerSite {
  origin: string; // the verified homepage's origin
  hosts: Set<string>; // hosts that are the employer's: its site, and job sites its pages link to
  boards: { jobBoard: JobBoard; boardId: string }[]; // supported boards its pages link to
  links: Link[]; // every link on its homepage and careers pages
  searchUrls: string[]; // careers search forms, with {q} where the search words go
  careerPages: string[];
}

const CAREERS_PATHS = ["/careers", "/jobs", "/graduates", "/early-careers", "/careers/graduates"];
const MAX_CAREERS_PAGES = 8;
const MIN_SITE_LINKS = 10;
const MAX_DEEPER_PAGES = 4;
const TLDS = [".com.au", ".com", ".org.au", ".net.au", ".edu.au", ".gov.au", ".au", ".org"];
const CAREERS_LINK =
  /\b(careers?|jobs?|vacanc(y|ies)|work(ing)? (with|for|at) us|join (us|our team)|employment|opportunities|graduates?|early careers|internships?)\b/i;
// Job sites an employer's careers page links to that aren't boards we fetch: their ads are found and verified one by
// one (methods c and d), and links to them count as the employer's.
const OTHER_ATS_HOSTS =
  /(^|\.)(pageuppeople\.com|successfactors\.(com|eu)|sapsf\.com|jobs\.sap\.com|taleo\.net|icims\.com|jobvite\.com|applynow\.net\.au|livehire\.com|elmotalent\.com\.au|oraclecloud\.com|dayforcehcm\.com|scouttalenthq\.com|recruitmentplatform\.com|myrecruitmentplus\.com|applytojob\.com|jobs\.jobvite\.com|smartrecruiters\.com|workday\.com|myworkdayjobs\.com|cornerstoneondemand\.com|csod\.com|brassring\.com|hirebridge\.com|employmenthero\.com|careers\.vic\.gov\.au|iworkfor\.nsw\.gov\.au|smartjobs\.qld\.gov\.au|jobs\.wa\.gov\.au|jobs\.tas\.gov\.au|jobs\.sa\.gov\.au|jobs\.act\.gov\.au|apsjobs\.gov\.au)$/i;

function isJobSiteHost(host: string): boolean {
  return OTHER_ATS_HOSTS.test(host.replace(/\.+$/, ""));
}

// Domains the employer's site might be on, most likely first: "Kraft Heinz" -> kraftheinz.com.au, kraftheinz.com, ...
const STATES: Record<string, string> = {
  nsw: "nsw",
  "new south wales": "nsw",
  vic: "vic",
  victoria: "vic",
  qld: "qld",
  queensland: "qld",
  wa: "wa",
  "western australia": "wa",
  sa: "sa",
  "south australia": "sa",
  tas: "tas",
  tasmania: "tas",
  act: "act",
  nt: "nt",
  "northern territory": "nt",
};

// A state government body's domain: "NSW Health" -> health.nsw.gov.au, "Queensland Health" -> health.qld.gov.au.
export function stateDomain(name: string): string | null {
  const text = ` ${name
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
  for (const [words, state] of Object.entries(STATES).sort((a, b) => b[0].length - a[0].length)) {
    if (!text.includes(` ${words} `)) continue;
    const rest = text
      .replace(` ${words} `, " ")
      .replace(/\b(government|department|of|the|state)\b/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return rest.length > 0 && rest.length <= 2 ? `${rest.join("")}.${state}.gov.au` : null;
  }
  return null;
}

export function guessDomains(name: string): string[] {
  // Only what a domain label can be: list text like "localhost#" or "2130706433#" must not become a host.
  const label = (slug: string | undefined) =>
    slug && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(slug) && /[a-z]/.test(slug) ? slug : undefined;
  const slugs = nameSlugs(name).filter((slug) => !slug.includes("_"));
  const [joined, hyphen, first] = [label(slugs[0]), label(slugs[1]), label(employerKey(name).split(" ")[0])];
  const domains: string[] = [];
  const government = stateDomain(name);
  if (government) domains.push(government);
  for (const tld of TLDS) if (joined) domains.push(`${joined}${tld}`);
  if (hyphen && hyphen !== joined) for (const tld of TLDS.slice(0, 2)) domains.push(`${hyphen}${tld}`);
  // The first word alone ("aldi" for "ALDI Stores") only when it's distinctive enough to be the brand.
  if (first && first !== joined && first.length >= 4) for (const tld of TLDS.slice(0, 2)) domains.push(`${first}${tld}`);
  // The first two words, without what follows ("Mandarin Oriental Hotel Group" -> mandarinoriental).
  const words = employerKey(name).split(" ");
  const twoWords = words.length >= 3 ? label(`${words[0]}${words[1]}`) : undefined;
  if (twoWords) for (const tld of TLDS.slice(0, 2)) domains.push(`${twoWords}${tld}`);
  return [...new Set(domains)];
}

// Whether a homepage is the employer's: its title or site name names it.
export function namesEmployer(pageHtml: string, name: string): boolean {
  const title = firstInner(pageHtml, "title") ?? "";
  let siteName = "";
  for (const { open } of elements(pageHtml, "meta")) {
    if (!/\bproperty\s*=\s*["']og:site_name["']/i.test(open)) continue;
    siteName = open.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1] ?? "";
    break;
  }
  const key = employerKey(name);
  if (!key) return false;
  for (const candidate of [siteName, ...cleanText(title).split(/\s+[|–—:-]\s+/)]) {
    const text = cleanText(candidate);
    if (!text) continue;
    if (nameSimilarity(text, name) >= 0.8) return true;
    // "ALDI Australia | Home" for "ALDI STORES LIMITED": every word of a short brand, at the start of the title.
    const words = employerKey(text);
    if (words.startsWith(key) || (key.startsWith(words) && words.length >= 4)) return true;
  }
  return false;
}

// The employer's homepage among the guessed domains, with its careers pages read. Null when no guess names it.
export async function findEmployerSite(
  name: string,
  get: Get = html,
  domains = guessDomains(name),
  tryHome: Get = get === html ? guess : get,
): Promise<EmployerSite | null> {
  // A page that names the employer but links almost nowhere (a parked domain, a holding page) is kept only if no
  // guess does better.
  let thin: EmployerSite | null = null;
  for (const domain of domains) {
    for (const origin of [`https://www.${domain}`, `https://${domain}`]) {
      const home = await tryHome(`${origin}/`);
      if (!home.ok || !namesEmployer(home.text, name)) continue;
      const site = await readSite(new URL(home.url).origin, home.text, get);
      if (site.links.length >= MIN_SITE_LINKS || site.careerPages.length > 0) return site;
      thin ??= site;
      break;
    }
  }
  return thin;
}

async function readSite(origin: string, homeHtml: string, get: Get = html): Promise<EmployerSite> {
  const site: EmployerSite = { origin, hosts: new Set([siteHost(origin)]), boards: [], links: [], searchUrls: [], careerPages: [] };
  const seen = new Set<string>();
  const addPage = (pageUrl: string, text: string) => {
    for (const link of linksIn(text, pageUrl)) {
      if (seen.has(link.url)) continue;
      seen.add(link.url);
      site.links.push(link);
      const board = boardOf(link.url);
      if (board && !site.boards.some((b) => b.jobBoard === board.jobBoard && b.boardId === board.boardId)) site.boards.push(board);
      const host = new URL(link.url).hostname.toLowerCase();
      if (board || isJobSiteHost(host)) site.hosts.add(host);
    }
    site.searchUrls.push(...searchForms(text, pageUrl));
  };
  addPage(origin, homeHtml);
  // Its careers pages: those the homepage links to (its own or a job site's), else the usual paths; then the careers
  // pages those link to (a graduate program's page under /careers), one level down.
  // The employer's own pages, or its pages on a job site: never another site it happens to link to.
  const onSite = (url: string) => {
    const host = new URL(url).hostname.toLowerCase();
    return isEmployerHost(url) && (onHosts(host, site.hosts) || isJobSiteHost(host));
  };
  const visited = new Set<string>();
  const careersLinks = (from: Link[]) =>
    from
      .filter((l) => CAREERS_LINK.test(l.text) || CAREERS_LINK.test(new URL(l.url).pathname))
      .filter((l) => onSite(l.url))
      .map((l) => l.url);
  const visit = async (urls: string[], max: number) => {
    for (const url of urls.filter((u) => !visited.has(u)).slice(0, max)) {
      visited.add(url);
      const before = site.links.length;
      const page = await get(url);
      if (!page.ok) continue;
      site.careerPages.push(page.url);
      site.hosts.add(new URL(page.url).hostname.toLowerCase());
      addPage(page.url, page.text);
      found.push(...site.links.slice(before));
    }
  };
  const found: Link[] = [];
  const subdomains = ["careers", "jobs"].map((sub) => `https://${sub}.${siteHost(origin)}/`);
  await visit(
    [...new Set([...careersLinks(site.links), ...CAREERS_PATHS.map((path) => `${origin}${path}`), ...subdomains])],
    MAX_CAREERS_PAGES,
  );
  await visit([...new Set(careersLinks(found))], MAX_DEEPER_PAGES);
  site.searchUrls = [...new Set(site.searchUrls)].slice(0, 3);
  return site;
}

// A host that is one of these or a subdomain of one: jobs.health.nsw.gov.au is health.nsw.gov.au's.
function onHosts(host: string, hosts: Set<string>): boolean {
  const bare = host
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
  return [...hosts].some((h) => bare === h || bare.endsWith(`.${h}`));
}

function siteHost(origin: string): string {
  return new URL(origin).hostname
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
}

// Every web link on a page, with its text cleaned.
export function linksIn(pageHtml: string, base: string): Link[] {
  const links: Link[] = [];
  for (const { open, inner } of elements(pageHtml, "a")) {
    const href = open.match(/\bhref\s*=\s*["']([^"'#][^"']*)["']/i)?.[1];
    if (inner === null || !href) continue;
    let url: URL;
    try {
      url = new URL(href.replace(/&amp;/g, "&"), base);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    url.hash = "";
    links.push({ url: url.href, text: cleanText(inner) });
  }
  return links;
}

// GET search forms on a page, as URLs with {q} in place of the search words.
export function searchForms(pageHtml: string, base: string): string[] {
  const urls: string[] = [];
  for (const { open, inner } of elements(pageHtml, "form")) {
    if (inner === null) continue;
    const method = open.match(/\bmethod\s*=\s*["']?(\w+)/i)?.[1]?.toLowerCase() ?? "get";
    if (method !== "get") continue;
    const input = [...elements(inner, "input")]
      .map((element) => element.open)
      .find((tag) => /\btype\s*=\s*["']?(search|text)/i.test(tag) || !/\btype\s*=/i.test(tag));
    const field = input?.match(/\bname\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!field || !/^(q|query|search|keywords?|k|term|text|s|searchtext|search_keyword)$/i.test(field)) continue;
    let action: URL;
    try {
      action = new URL(open.match(/\baction\s*=\s*["']([^"']*)["']/i)?.[1]?.replace(/&amp;/g, "&") || base, base);
    } catch {
      continue;
    }
    if (action.protocol !== "https:" && action.protocol !== "http:") continue;
    action.searchParams.set(field, "{q}");
    urls.push(action.href.replace(encodeURIComponent("{q}"), "{q}"));
  }
  return urls;
}

// The URLs a site's sitemaps list (robots.txt Sitemap lines, else /sitemap.xml), following sitemap indexes one level,
// up to maxUrls.
export async function sitemapUrls(origin: string, get: Get = (u) => politeGet(u), maxUrls = 20_000): Promise<string[]> {
  const robots = await get(`${origin}/robots.txt`);
  const listed = robots.ok ? [...robots.text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]!) : [];
  const queue = listed.length > 0 ? listed.slice(0, 10) : [`${origin}/sitemap.xml`];
  const urls: string[] = [];
  for (let i = 0; i < queue.length && i < 25 && urls.length < maxUrls; i++) {
    const res = await get(queue[i]!);
    if (!res.ok) continue;
    const locs = [...res.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, "&"));
    if (/<sitemapindex\b/i.test(res.text)) {
      // A sitemap index: its job sitemaps first.
      queue.push(...locs.sort((a, b) => Number(/job|career|vacanc|position/i.test(b)) - Number(/job|career|vacanc|position/i.test(a))));
    } else urls.push(...locs);
  }
  return urls.slice(0, maxUrls);
}

const WORKDAY_INSTANCES = ["wd3", "wd1", "wd5", "wd10", "wd12", "wd103", "wd105", "wd108"];

// Workday tenants named like the employer: a tenant's robots.txt lists a sitemap per career site, so each becomes a
// board id ("{tenant}.wdN/{site}"). A tenant that doesn't exist answers 4xx.
export async function probeWorkday(
  name: string,
  readRobots: (origin: string) => Promise<{ status: number | null; text: string }> = robotsFile,
): Promise<string[]> {
  const ids: string[] = [];
  for (const slug of nameSlugs(name)
    .filter((s) => /^[a-z0-9]+$/.test(s))
    .slice(0, 2)) {
    for (const instance of WORKDAY_INSTANCES) {
      const res = await readRobots(`https://${slug}.${instance}.myworkdayjobs.com`);
      if (res.status !== 200) continue;
      for (const [, url] of res.text.matchAll(/^\s*sitemap:\s*(\S+)/gim)) {
        const site = url!.match(/myworkdayjobs\.com\/([^/]+)\/siteMap\.xml/i)?.[1];
        if (site) ids.push(`${slug}.${instance}/${site}`);
      }
      if (ids.length > 0) return ids;
    }
  }
  return ids;
}

// Boards whose public API answers for a slug named like the employer. SmartRecruiters' API is left out: its
// robots.txt disallows everyone but LinkedIn.
const PROBES: { jobBoard: JobBoard; url: (slug: string) => string }[] = [
  { jobBoard: "greenhouse", url: (s) => `https://boards-api.greenhouse.io/v1/boards/${s}` },
  { jobBoard: "lever", url: (s) => `https://api.lever.co/v0/postings/${s}?mode=json&limit=1` },
  { jobBoard: "ashby", url: (s) => `https://api.ashbyhq.com/posting-api/job-board/${s}` },
  { jobBoard: "workable", url: (s) => `https://apply.workable.com/api/v1/widget/accounts/${s}` },
];

export async function probeBoards(
  name: string,
  get: Get = (u) => politeGet(u, { retries: 1, accept: "application/json" }),
  readRobots: (origin: string) => Promise<{ status: number | null; text: string }> = robotsFile,
) {
  const found: { jobBoard: JobBoard; boardId: string }[] = [];
  for (const slug of nameSlugs(name)
    .filter((s) => /^[a-z0-9-]+$/.test(s))
    .slice(0, 2)) {
    for (const probe of PROBES) {
      const res = await get(probe.url(slug));
      if (res.ok && /json/i.test(res.contentType)) found.push({ jobBoard: probe.jobBoard, boardId: slug });
    }
  }
  for (const boardId of await probeWorkday(name, readRobots)) found.push({ jobBoard: "workday", boardId });
  return found;
}
