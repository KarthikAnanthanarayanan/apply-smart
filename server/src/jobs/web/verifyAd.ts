import { dayforcePosting, jobPostings, microdataPosting } from "../boards/shared/jsonLd.js";
import { isRecord, webUrlOrNull } from "../boards/shared/http.js";
import { cleanText, elements, firstInner, withoutElements } from "../boards/shared/html.js";
import { placeJob, saysElsewhere } from "../location/normalise.js";
import { employerKey, isEmployer, nameVariants, placesAgree, titleSimilarity, TITLE_MATCH, words } from "./fuzzy.js";
import { politeGet, type PoliteResult } from "./politeFetch.js";
import { needsJavaScript, renderPage } from "./render.js";

// Sites that list other employers' ads: never a role's ad, whatever they say.
const NOT_EMPLOYER_HOSTS =
  /(^|\.)(seek\.com\.au|seek\.co\.nz|indeed\.com|au\.indeed\.com|linkedin\.com|glassdoor\.(com|com\.au)|jora\.com|gradconnection\.com|gradaustralia\.com\.au|prosple\.com|careerone\.com\.au|adzuna\.com\.au|ethicaljobs\.com\.au|jobgether\.com|talent\.com|simplyhired\.com|ziprecruiter\.com|github\.com|githubusercontent\.com)$/i;

export function isEmployerHost(url: string): boolean {
  try {
    return !NOT_EMPLOYER_HOSTS.test(new URL(url).hostname.replace(/\.+$/, ""));
  } catch {
    return false;
  }
}

// Job sites an employer's careers page links to that aren't boards we fetch: their ads are found and verified one by
// one (methods c and d), and links to them count as the employer's.
const OTHER_ATS_HOSTS =
  /(^|\.)(pageuppeople\.com|successfactors\.(com|eu)|sapsf\.com|jobs\.sap\.com|taleo\.net|icims\.com|jobvite\.com|applynow\.net\.au|livehire\.com|elmotalent\.com\.au|oraclecloud\.com|dayforcehcm\.com|scouttalenthq\.com|recruitmentplatform\.com|myrecruitmentplus\.com|applytojob\.com|jobs\.jobvite\.com|smartrecruiters\.com|workday\.com|myworkdayjobs\.com|cornerstoneondemand\.com|csod\.com|brassring\.com|hirebridge\.com|employmenthero\.com|careers\.vic\.gov\.au|iworkfor\.nsw\.gov\.au|smartjobs\.qld\.gov\.au|jobs\.wa\.gov\.au|jobs\.tas\.gov\.au|jobs\.sa\.gov\.au|jobs\.act\.gov\.au|apsjobs\.gov\.au)$/i;

export function isJobSiteHost(host: string): boolean {
  return OTHER_ATS_HOSTS.test(host.replace(/\.+$/, ""));
}

// An employer's ad, as read from its own page.
export interface VerifiedAd {
  url: string; // after redirects
  title: string;
  score: number; // titleSimilarity of the role's title to the ad's
  employer: string | null; // the ad's hiring organisation
  description: string | null; // HTML, from the ad's JSON-LD
  datePosted: string | null;
  employmentType: string | null;
  location: string | null; // the ad's own words for where the job is
  inAustralia: boolean | null; // null when the ad doesn't say where it is
  city: string | null;
  state: string | null;
}

export type Verification = { ok: true; ad: VerifiedAd } | { ok: false; reason: string; transient: boolean; score?: number; gone?: boolean };

// Fetches a candidate ad and checks it is live today, is a job ad (a schema.org JobPosting, or a page under a job path
// with an Apply action), is the role (its title scores at least TITLE_MATCH), is the employer's (its hiring
// organisation is the employer, or the link is on a site already tied to the employer), and is in Australia, or at
// the place abroad the list gives the role. Every outcome is logged with its score.
export interface Role {
  company: string;
  title: string;
  city: string | null;
  state: string | null;
  placeKnown: boolean; // whether the role's place is a known Australian one; when it isn't, only an ad in Australia is kept
  location?: string | null;
}
type Get = (url: string) => Promise<PoliteResult>;
const adPage: Get = (u) => politeGet(u, { accept: "text/html,application/xhtml+xml" });

export async function verifyAd(
  url: string,
  role: Role,
  employerHosts: Set<string>,
  get: Get = adPage,
  // For a page that draws its ad with JavaScript: by default a headless browser, when the page is read the usual way.
  render: Get | null = get === adPage ? renderPage : null,
): Promise<Verification> {
  if (!webUrlOrNull(url) || !isEmployerHost(url)) return { ok: false, reason: "not an employer's site", transient: false };
  const res = await get(url);
  if (!res.ok) {
    return { ok: false, reason: res.reason, transient: res.transient, gone: res.status === 404 || res.status === 410 };
  }
  if (!isEmployerHost(res.url)) return { ok: false, reason: "redirected off the employer's site", transient: false };
  const first = check(res.text, res.url, role, employerHosts);
  if (first.ok || !first.unread || !render || !needsJavaScript(res.text)) return first;
  // The page as served has no ad to read: the ad as the browser draws it.
  const drawn = await render(res.url);
  if (!drawn.ok || !isEmployerHost(drawn.url)) return first;
  return check(drawn.text, drawn.url, role, employerHosts);
}

// The checks on an ad page's HTML. unread: the page gave no ad to check (no title, another title, not an ad), which
// the page drawn by JavaScript may.
function check(html: string, url: string, role: Role, employerHosts: Set<string>): Verification & { unread?: boolean } {
  const ad = readAd(html, url, role.title);
  if (!ad) return { ok: false, reason: "the page has no title", transient: false, unread: true };
  ad.score = Math.max(titleSimilarity(role.title, ad.title), titleSimilarity(withoutPlace(role.title, ad.location), ad.title));
  const log = (verdict: string) => console.log(`verify ${verdict} score=${ad.score.toFixed(2)} "${role.title}" ~ "${ad.title}" ${url}`);
  if (ad.score < TITLE_MATCH) {
    log("rejected (title)");
    return { ok: false, reason: `title doesn't match (best ${ad.score.toFixed(2)})`, transient: false, score: ad.score, unread: true };
  }
  const host = new URL(url).hostname.toLowerCase();
  const onEmployerSite = [...employerHosts].some((h) => host === h || host.endsWith(`.${h}`));
  const byEmployer = ad.employer !== null && isEmployer(ad.employer, role.company);
  // A job site serves many employers: an ad there is the employer's only when it names the employer.
  const ours = byEmployer || (onEmployerSite && (!isJobSiteHost(host) || (ad.employer === null && pageNames(html, role.company))));
  if (!ours) {
    log("rejected (employer)");
    return { ok: false, reason: "not shown to be the employer's ad", transient: false, score: ad.score };
  }
  if (jobPostings(html).length === 0 && !microdataPosting(html) && !dayforcePosting(html) && !looksLikeAdPage(html, url)) {
    log("rejected (not a job ad)");
    return { ok: false, reason: "the page isn't a job ad", transient: false, score: ad.score, unread: true };
  }
  // A role the list places abroad ("Diemen") is the employer's ad at that place.
  const abroadAsListed = ad.inAustralia === false && !role.placeKnown && samePlace(role.location ?? null, ad.location);
  if (ad.inAustralia === false && !abroadAsListed) {
    log("rejected (place)");
    return { ok: false, reason: "the ad is outside Australia", transient: false, score: ad.score };
  }
  if (ad.inAustralia === null && !role.placeKnown) {
    log("rejected (place)");
    return { ok: false, reason: "neither the list nor the ad places it in Australia", transient: false, score: ad.score };
  }
  if (!abroadAsListed && !placesAgree(role, ad)) {
    log("rejected (place)");
    return { ok: false, reason: "the ad is in another state", transient: false, score: ad.score };
  }
  log("accepted");
  return { ok: true, ad };
}

// A list can wrap an ad's title in the ad's place ("Davoren Park, Adelaide Administration Assistant SA 5113" for the
// ad "Administration Assistant" at Davoren Park, Adelaide SA 5113): the title without the place words at either end.
export function withoutPlace(title: string, location: string | null): string {
  const place = new Set(words(location ?? ""));
  const all = words(title);
  let start = 0;
  let end = all.length;
  while (start < end && place.has(all[start]!)) start++;
  while (end > start && place.has(all[end - 1]!)) end--;
  return start === end || (start === 0 && end === all.length) ? title : all.slice(start, end).join(" ");
}

// Whether a page's text names the employer: one of its names in full ("Mandarin Oriental"), or the first word of one
// when that word is distinctive ("ALDI" for "ALDI Stores Limited").
export function pageNames(html: string, employer: string): boolean {
  const text = ` ${words(cleanText(withoutElements(withoutElements(html, "script"), "style"))).join(" ")} `;
  return nameVariants(employer).some((variant) => {
    const key = employerKey(variant);
    const first = key.split(" ")[0] ?? "";
    return (key !== "" && text.includes(` ${key} `)) || (first.length >= 4 && text.includes(` ${first} `));
  });
}

// Paths an employer's job ads live under ("/careers/job/123", "/jobs/graduate-analyst", "?jobId=42").
const JOB_PATH =
  /\/(jobs?|careers?|vacanc(y|ies)|positions?|openings?|opportunit(y|ies)|requisitions?|job-?details?|postings?)(\/|-|$)|[?&](job_?id|jobid|req_?id|requisition_?id)=/i;

// A page with no JobPosting data is an ad only when it's under a job path and offers to apply: a page about a service
// ("/service/field-service") can share a role's words.
export function looksLikeAdPage(html: string, url: string): boolean {
  let path: string;
  try {
    const parsed = new URL(url);
    path = parsed.pathname + parsed.search;
  } catch {
    return false;
  }
  if (!JOB_PATH.test(path)) return false;
  for (const tag of ["a", "button"])
    for (const { inner } of elements(html, tag)) if (inner !== null && /\bapply\b/i.test(cleanText(inner))) return true;
  // An <input> or a custom element ("<rpl-button label="Apply now">") whose value or label says Apply.
  return /<(input|[a-z]+-[a-z-]+)\b[^>]*\b(value|label|aria-label)\s*=\s*["'][^"']*\bapply\b/i.test(html);
}

// Whether an ad's place is the place the list gives: every word of the list's ("Diemen") in the ad's.
function samePlace(listed: string | null, adLocation: string | null): boolean {
  const want = words(listed ?? "");
  const have = new Set(words(adLocation ?? ""));
  return want.length > 0 && want.every((word) => have.has(word));
}

// The ad's fields from its JSON-LD JobPosting, else its <h1> or a part of its <title>: the one closest to the title
// looked for ("Acme ELMO - Careers - View Job - IT Support Technician"), else the first. Every field is cleaned text
// except the description, kept as the employer's HTML for jobDescription to turn into text.
export function readAd(html: string, url: string, lookingFor?: string): VerifiedAd | null {
  const posting = jobPostings(html)[0] ?? microdataPosting(html) ?? dayforcePosting(html) ?? undefined;
  const text = (value: unknown) => (typeof value === "string" && cleanText(value) ? cleanText(value) : null);
  const heading = text(firstInner(html, "h1"));
  const titleParts = (firstInner(html, "title") ?? "")
    .split(/\s+[|–—-]\s+/)
    .map((part) => text(part.replace(/\s+job (details|description|advert(isement)?)\s*$/i, "")))
    .filter((part): part is string => part !== null);
  const shown = [heading, ...titleParts].filter((part): part is string => part !== null);
  const closest =
    lookingFor === undefined
      ? shown[0]
      : shown.reduce<string | undefined>(
          (best, part) => (best === undefined || titleSimilarity(lookingFor, part) > titleSimilarity(lookingFor, best) ? part : best),
          undefined,
        );
  const title = text(posting?.title) ?? closest;
  if (!title) return null;
  const org = posting?.hiringOrganization;
  const employer = isRecord(org) ? text(org.name) : text(org);
  const location = postingLocation(posting?.jobLocation);
  const place = location ? placeJob({ locations: location.map((l) => ({ address: l })) }) : null;
  return {
    url,
    title,
    score: 0,
    employer,
    description: typeof posting?.description === "string" ? posting.description : null,
    datePosted: text(posting?.datePosted),
    employmentType: Array.isArray(posting?.employmentType) ? posting.employmentType.map(String).join(", ") : text(posting?.employmentType),
    location: location?.join("; ") ?? null,
    // A place we can't read ("Altona Meadows") says nothing: only one clearly abroad is outside Australia.
    inAustralia: place?.country === "Australia" ? true : location && location.some((text) => saysElsewhere(text)) ? false : null,
    city: place?.city ?? null,
    state: place?.state ?? null,
  };
}

function postingLocation(value: unknown): string[] | null {
  const places = (Array.isArray(value) ? value : value ? [value] : []).flatMap((place) => {
    const address = isRecord(place) ? place.address : null;
    if (typeof address === "string") return [cleanText(address)];
    if (!isRecord(address)) return [];
    const parts = [address.addressLocality, address.addressRegion, address.postalCode, address.addressCountry]
      .map((part) => (isRecord(part) ? part.name : part))
      .filter((part): part is string => typeof part === "string" && part.trim() !== "")
      .map(cleanText);
    return parts.length > 0 ? [parts.join(", ")] : [];
  });
  return places.length > 0 ? places : null;
}
