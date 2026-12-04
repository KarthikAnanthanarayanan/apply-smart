import { boardOf } from "../discovery/discoverCompanies.js";
import type { JobBoard } from "../boards/shared/http.js";
import { cleanText } from "../boards/githubList.js";
import { elements, firstInner } from "../boards/shared/html.js";
import { employerKey, nameSimilarity, nameSlugs } from "./fuzzy.js";
import { politeGet, robotsFile, type PoliteResult } from "./politeFetch.js";
import { needsJavaScript, renderPage } from "./render.js";
import { isEmployerHost, isJobSiteHost } from "./verifyAd.js";

export { isJobSiteHost };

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
const MORE_TLDS = [".edu", ".net", ".io", ".co", ".ai"]; // tried last, for the joined name only
const STATE_CODES = ["nsw", "vic", "qld", "wa", "sa", "tas", "act", "nt"];
const CAREERS_LINK =
  /\b(careers?|jobs?|vacanc(y|ies)|work(ing)? (with|for|at) us|join (us|our team)|employment|opportunities|graduates?|early careers|internships?)\b/i;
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
    if (rest.length > 0 && rest.length <= 2) return `${rest.join("")}.${state}.gov.au`;
    // "NSW Department of Communities and Justice" -> dcj.nsw.gov.au: the body's initials, "Department" included.
    const initials = text
      .replace(` ${words} `, " ")
      .replace(/\b(government|of|the|state|and)\b/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => word[0])
      .join("");
    return initials.length >= 2 && initials.length <= 5 ? `${initials}.${state}.gov.au` : null;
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
  // A name that is a domain ("epa.vic.gov.au"): that domain.
  const asDomain = name
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
  if (/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(asDomain) && /[a-z]/.test(asDomain.split(".")[0]!)) domains.push(asDomain);
  const government = stateDomain(name);
  if (government) domains.push(government);
  // "The University of Sydney" -> sydney.edu.au.
  const university = name.match(/\buniversity of (?:the )?([a-z][a-z ]{1,40})$/i)?.[1];
  const uniSlug = university ? label(employerKey(university).replace(/ /g, "")) : undefined;
  if (uniSlug) domains.push(`${uniSlug}.edu.au`, `${uniSlug}.edu`);
  for (const tld of TLDS) if (joined) domains.push(`${joined}${tld}`);
  if (hyphen && hyphen !== joined) for (const tld of TLDS.slice(0, 2)) domains.push(`${hyphen}${tld}`);
  // The first word alone ("aldi" for "ALDI Stores", "goodstart" for "Goodstart Early Learning") only when it's
  // distinctive enough to be the brand, or written as an acronym ("ANZ Bank").
  const acronymFirst = /^[A-Z]{2,5}$/.test(name.trim().split(/\s+/)[0] ?? "");
  if (first && first !== joined && (first.length >= 4 || acronymFirst)) for (const tld of TLDS.slice(0, 3)) domains.push(`${first}${tld}`);
  // The first two words, without what follows ("Mandarin Oriental Hotel Group" -> mandarinoriental).
  const words = employerKey(name).split(" ");
  const twoWords = words.length >= 3 ? label(`${words[0]}${words[1]}`) : undefined;
  if (twoWords) for (const tld of TLDS.slice(0, 2)) domains.push(`${twoWords}${tld}`);
  // An acronym ("DEECA", "CFA") may be a state body's, or a federal one's ("CSC" -> csc.gov.au).
  const acronym = /^[A-Z]{2,6}$/.test(name.trim()) ? label(name.trim().toLowerCase()) : undefined;
  if (acronym) for (const state of STATE_CODES) domains.push(`${acronym}.${state}.gov.au`);
  if (acronym) domains.push(`${acronym}.gov.au`);
  // A long name's initials ("Small Animal Specialist Hospital" -> sash.com.au).
  const keyWords = employerKey(name)
    .split(" ")
    .filter((word) => word !== "and" && word !== "of" && word !== "the");
  const initials = keyWords.length >= 3 && keyWords.length <= 5 ? label(keyWords.map((word) => word[0]).join("")) : undefined;
  if (initials && initials !== acronym) for (const tld of [".com.au", ".org.au"]) domains.push(`${initials}${tld}`);
  if (joined) for (const tld of MORE_TLDS) domains.push(`${joined}${tld}`);
  return [...new Set(domains)];
}

// Whether a homepage is the employer's: its title or site name names it. A title that is only the first word of a longer
// name ("Austin" for Austin Health, "Secret" for the Secret Intelligence Service) counts only on an Australian site
// (aldi.com.au's "ALDI Australia"): elsewhere it's another business with a common word for a name.
export function namesEmployer(pageHtml: string, name: string, host?: string): boolean {
  const title = firstInner(pageHtml, "title") ?? "";
  let siteName = "";
  for (const { open } of elements(pageHtml, "meta")) {
    if (!/\bproperty\s*=\s*["']og:site_name["']/i.test(open)) continue;
    siteName = open.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1] ?? "";
    break;
  }
  const key = employerKey(name);
  if (!key) return false;
  const australian = host === undefined || /\.au\.?$/i.test(host);
  for (const candidate of [siteName, ...cleanText(title).split(/\s+[|–—:-]\s+/)]) {
    const text = cleanText(candidate);
    if (!text) continue;
    // "ALDI Australia | Home" for "ALDI STORES LIMITED": every word of a short brand, at the start of the title; or
    // the acronym the name starts with ("ANZ" for "ANZ Bank").
    const words = employerKey(text);
    const firstWordOnly = key.startsWith(`${words} `) && !words.includes(" ");
    if (firstWordOnly && !australian) continue;
    if (nameSimilarity(text, name) >= 0.8) return true;
    if (words.startsWith(key)) return true;
    if (key.startsWith(words) && words.length >= 4) return true;
    const acronym = name.trim().split(/\s+/)[0] ?? "";
    if (/^[A-Z]{2,5}$/.test(acronym) && words === acronym.toLowerCase()) return true;
  }
  return false;
}

// The employer's homepage among the guessed domains, with its careers pages read. Null when no guess names it.
export async function findEmployerSite(
  name: string,
  get: Get = html,
  domains = guessDomains(name),
  tryHome: Get = get === html ? guess : get,
  // For pages drawn by JavaScript: a headless browser, when pages are read the usual way.
  render: Get | null = get === html ? renderPage : null,
): Promise<EmployerSite | null> {
  // A page that names the employer but links almost nowhere (a parked domain, a holding page) is kept only if no
  // guess does better.
  let thin: EmployerSite | null = null;
  for (const domain of domains) {
    for (const origin of [`https://www.${domain}`, `https://${domain}`]) {
      const home = await tryHome(`${origin}/`);
      if (!home.ok || !sameName(domain, home.url) || !namesEmployer(home.text, name, new URL(home.url).hostname)) continue;
      const drawn = render && needsJavaScript(home.text) ? await render(home.url) : null;
      const site = await readSite(new URL(home.url).origin, drawn?.ok ? drawn.text : home.text, get, render);
      if (site.links.length >= MIN_SITE_LINKS || site.careerPages.length > 0) return site;
      thin ??= site;
      break;
    }
  }
  return thin;
}

// Whether a guessed domain's homepage stayed with that name: samaritans.org.au sent to a domain marketplace (atom.com)
// isn't the employer's, while kraftheinz.com.au sent to kraftheinzcompany.com may be.
function sameName(domain: string, finalUrl: string): boolean {
  const final = siteHost(finalUrl);
  if (final === domain || final.endsWith(`.${domain}`)) return true;
  const [guessed, landed] = [domain.split(".")[0]!, final.split(".")[0]!];
  return landed.includes(guessed) || guessed.includes(landed);
}

async function readSite(origin: string, homeHtml: string, get: Get = html, render: Get | null = null): Promise<EmployerSite> {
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
      // A job site it links to, or its own careers host (careers.anz.com, linked from anz.com.au), is the employer's.
      if (board || isJobSiteHost(host) || isSisterCareersHost(host, origin)) site.hosts.add(host);
    }
    site.searchUrls.push(...searchForms(text, pageUrl));
  };
  addPage(origin, homeHtml);
  // Its careers pages: those the homepage links to (its own or a job site's), else the usual paths; then the careers
  // pages those link to (a graduate program's page under /careers), one level down.
  // The employer's own pages, or its pages on a job site: never another site it happens to link to.
  const onSite = (url: string) => {
    const host = new URL(url).hostname.toLowerCase();
    return isEmployerHost(url) && (onHosts(host, site.hosts) || isJobSiteHost(host) || isSisterCareersHost(host, origin));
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
      let page = await get(url);
      if (!page.ok) continue;
      if (render && needsJavaScript(page.text, page.url)) {
        const drawn = await render(page.url);
        if (drawn.ok) page = drawn;
      }
      site.careerPages.push(page.url);
      site.hosts.add(new URL(page.url).hostname.toLowerCase());
      addPage(page.url, page.text);
      found.push(...site.links.slice(before));
    }
  };
  const found: Link[] = [];
  // Its careers subdomains, and on a .com.au site the .com one's (careers.anz.com for anz.com.au).
  const host = siteHost(origin);
  const sister = host.endsWith(".com.au") ? [`https://careers.${host.replace(/\.com\.au$/, ".com")}/`] : [];
  const subdomains = [...["careers", "jobs"].map((sub) => `https://${sub}.${host}/`), ...sister];
  await visit(
    [...new Set([...careersLinks(site.links), ...CAREERS_PATHS.map((path) => `${origin}${path}`), ...subdomains])],
    MAX_CAREERS_PAGES,
  );
  await visit([...new Set(careersLinks(found))], MAX_DEEPER_PAGES);
  site.searchUrls = [...new Set(site.searchUrls)].slice(0, 3);
  return site;
}

// Where the employer's sitemaps may list its ads: its own site, its careers hosts (careers.acme.com), and the job sites
// its pages link to. A job site serves many employers, so only its URLs under the paths the employer's links use
// ("/513/") are the employer's.
export function sitemapSources(
  site: Pick<EmployerSite, "origin" | "links" | "careerPages">,
  max = 5,
): { origin: string; prefixes: string[] | null }[] {
  const own = siteHost(site.origin);
  const sources = new Map<string, Set<string> | null>([[site.origin, null]]);
  for (const url of [...site.careerPages, ...site.links.map((l) => l.url)]) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    const host = parsed.hostname.toLowerCase();
    if (isJobSiteHost(host)) {
      const segment = parsed.pathname.split("/").filter(Boolean)[0];
      if (!segment) continue;
      const prefixes = sources.get(parsed.origin) ?? new Set<string>();
      sources.set(parsed.origin, prefixes.add(`/${segment}/`));
    } else if (
      (onHosts(host, new Set([own])) || isSisterCareersHost(host, site.origin)) &&
      !sources.has(parsed.origin) &&
      /careers?|jobs?/i.test(host)
    )
      sources.set(parsed.origin, null);
  }
  return [...sources].slice(0, max).map(([origin, prefixes]) => ({ origin, prefixes: prefixes ? [...prefixes] : null }));
}

// State government job portals whose ads we can read: their sitemaps list every ad (under prefix), and each ad names
// its agency. NSW's (iworkfor) and Tasmania's portals put a bot check in front of their ads, Queensland's blocks us,
// the NT's and the APS's show their jobs only to JavaScript, and SA's doesn't answer: those are left out.
const GOV_PORTALS: Record<string, { origin: string; prefixes: string[] }> = {
  vic: { origin: "https://www.careers.vic.gov.au", prefixes: ["/job/"] },
  wa: { origin: "https://search.jobs.wa.gov.au", prefixes: ["/jobs/"] },
};
const STATE_NAMES: [RegExp, string][] = [
  [/\b(nsw|new south wales)\b/i, "nsw"],
  [/\b(vic|victoria|victorian)\b/i, "vic"],
  [/\b(qld|queensland)\b/i, "qld"],
  [/\b(wa|western australian?)\b/i, "wa"],
  [/\b(sa|south australian?)\b/i, "sa"],
  [/\b(tas|tasmanian?)\b/i, "tas"],
  [/\b(act)\b/i, "act"],
  [/\b(nt|northern territory)\b/i, "nt"],
];

// The job portal of the state government the employer is part of, going by its site's domain (".vic.gov.au") or its
// name ("WA Government", "Victorian Department of Health"); null when it's none or its state's portal can't be read.
export function governmentPortal(employer: string, siteOrigin: string | null): { origin: string; prefixes: string[] } | null {
  const host = siteOrigin ? new URL(siteOrigin).hostname.toLowerCase() : "";
  const byDomain = host.match(/\.(nsw|vic|qld|wa|sa|tas|act|nt)\.gov\.au$/)?.[1];
  const byName = /\b(government|state service|department|dept)\b/i.test(employer)
    ? STATE_NAMES.find(([pattern]) => pattern.test(employer))?.[1]
    : undefined;
  const state = byDomain ?? byName;
  return state ? (GOV_PORTALS[state] ?? null) : null;
}

// The employer's careers site on a sister domain: careers.anz.com for anz.com.au, jobs.acme.com for acme.com.au,
// aldicareers.com.au for aldi.com.au.
export function isSisterCareersHost(host: string, siteOrigin: string): boolean {
  const label = siteHost(siteOrigin).split(".")[0]!;
  const parts = host
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/^www\./, "")
    .split(".");
  const [sub, name, ...rest] = parts;
  if (/^(careers?|jobs|join|work)$/.test(sub ?? "") && name === label && rest.length >= 1 && rest.length <= 2) return true;
  const careersOf = new RegExp(`^(${label}(careers?|jobs)|(careers?|jobs|workfor|workat|joinus)${label})$`);
  return label.length >= 3 && careersOf.test(sub ?? "") && parts.length >= 2 && parts.length <= 3;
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

// The sitemap protocol's own limit: a careers site's feed of every ad, descriptions and all, can pass 5 MB.
const SITEMAP_MAX_BYTES = 50_000_000;

// The URLs a site's sitemaps list (robots.txt Sitemap lines, else /sitemap.xml), following sitemap indexes one level,
// up to maxUrls. A "sitemap" that is an RSS or Atom feed (SuccessFactors careers sites serve one) lists its items' links.
export async function sitemapUrls(
  origin: string,
  get: Get = (u) => politeGet(u, { maxBytes: SITEMAP_MAX_BYTES }),
  maxUrls = 20_000,
): Promise<string[]> {
  const robots = await get(`${origin}/robots.txt`);
  const listed = robots.ok ? [...robots.text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]!) : [];
  const queue = listed.length > 0 ? listed.slice(0, 10) : [`${origin}/sitemap.xml`];
  const urls: string[] = [];
  for (let i = 0; i < queue.length && i < 25 && urls.length < maxUrls; i++) {
    const res = await get(queue[i]!);
    if (!res.ok) continue;
    const entries = /<(rss|feed)\b/i.test(res.text.slice(0, 2000))
      ? feedLinks(res.text)
      : [...res.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!);
    const locs = entries.map((url) => url.replace(/&amp;/g, "&"));
    if (/<sitemapindex\b/i.test(res.text)) {
      // A sitemap index: its job sitemaps first.
      queue.push(...locs.sort((a, b) => Number(/job|career|vacanc|position/i.test(b)) - Number(/job|career|vacanc|position/i.test(a))));
    } else urls.push(...locs);
  }
  return urls.slice(0, maxUrls);
}

// Each RSS item's or Atom entry's first link, read from at most 2,000 characters: linear in the feed's size.
export function feedLinks(xml: string): string[] {
  const starts = [...xml.matchAll(/<(?:item|entry)\b/gi)].map((m) => m.index);
  const links: string[] = [];
  for (const [i, start] of starts.entries()) {
    const item = xml.slice(start, starts[i + 1] ?? xml.length);
    const at = item.search(/<link\b/i);
    if (at < 0) continue;
    const tag = /^<link\b(?:[^>]*?\bhref="([^"]+)"|[^>]*>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+))/i.exec(item.slice(at, at + 2000));
    const url = tag?.[1] ?? tag?.[2];
    if (url) links.push(url);
  }
  return links;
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

// Employers whose careers site we read from its own API, by the name they go by.
const CAREERS_SITES: Record<string, { jobBoard: JobBoard; boardId: string }> = {
  tiktok: { jobBoard: "tiktok", boardId: "tiktok" },
};

export async function probeBoards(
  name: string,
  get: Get = (u) => politeGet(u, { retries: 1, accept: "application/json" }),
  readRobots: (origin: string) => Promise<{ status: number | null; text: string }> = robotsFile,
) {
  const found: { jobBoard: JobBoard; boardId: string }[] = [];
  for (const slug of nameSlugs(name)
    .filter((s) => /^[a-z0-9-]+$/.test(s))
    .slice(0, 2)) {
    const site = CAREERS_SITES[slug];
    if (site) found.push(site);
    for (const probe of PROBES) {
      const res = await get(probe.url(slug));
      if (res.ok && /json/i.test(res.contentType)) found.push({ jobBoard: probe.jobBoard, boardId: slug });
    }
  }
  for (const boardId of await probeWorkday(name, readRobots)) found.push({ jobBoard: "workday", boardId });
  return found;
}
