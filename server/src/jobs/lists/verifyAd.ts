import { jobPostings } from "../boards/shared/jsonLd.js";
import { isRecord, webUrlOrNull } from "../boards/shared/http.js";
import { cleanText } from "../boards/githubList.js";
import { placeJob } from "../location/normalise.js";
import { nameSimilarity, NAME_MATCH, placesAgree, titleSimilarity, TITLE_MATCH } from "./fuzzy.js";
import { politeGet, type PoliteResult } from "./politeFetch.js";
import type { ListRole } from "../boards/githubList.js";

// Sites that list other employers' ads (and the list itself): never a role's ad, whatever they say.
const NOT_EMPLOYER_HOSTS =
  /(^|\.)(workopia\.io|seek\.com\.au|seek\.co\.nz|indeed\.com|au\.indeed\.com|linkedin\.com|glassdoor\.(com|com\.au)|jora\.com|gradconnection\.com|gradaustralia\.com\.au|prosple\.com|careerone\.com\.au|adzuna\.com\.au|ethicaljobs\.com\.au|jobgether\.com|talent\.com|simplyhired\.com|ziprecruiter\.com|github\.com|githubusercontent\.com)$/i;

export function isEmployerHost(url: string): boolean {
  try {
    return !NOT_EMPLOYER_HOSTS.test(new URL(url).hostname);
  } catch {
    return false;
  }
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

// Fetches a candidate ad and checks it is live today, is the role (its title scores at least TITLE_MATCH), is the
// employer's (its hiring organisation is the employer, or the link is on a site already tied to the employer), and is
// in Australia. Every outcome is logged with its score.
export async function verifyAd(
  url: string,
  role: Pick<ListRole, "company" | "title" | "city" | "state" | "placeKnown">,
  employerHosts: Set<string>,
  get: (url: string) => Promise<PoliteResult> = (u) => politeGet(u, { accept: "text/html,application/xhtml+xml" }),
): Promise<Verification> {
  if (!webUrlOrNull(url) || !isEmployerHost(url)) return { ok: false, reason: "not an employer's site", transient: false };
  const res = await get(url);
  if (!res.ok) {
    return { ok: false, reason: res.reason, transient: res.transient, gone: res.status === 404 || res.status === 410 };
  }
  if (!isEmployerHost(res.url)) return { ok: false, reason: "redirected off the employer's site", transient: false };
  const ad = readAd(res.text, res.url);
  if (!ad) return { ok: false, reason: "the page has no title", transient: false };
  ad.score = titleSimilarity(role.title, ad.title);
  const log = (verdict: string) => console.log(`verify ${verdict} score=${ad.score.toFixed(2)} "${role.title}" ~ "${ad.title}" ${res.url}`);
  if (ad.score < TITLE_MATCH) {
    log("rejected (title)");
    return { ok: false, reason: `title doesn't match (best ${ad.score.toFixed(2)})`, transient: false, score: ad.score };
  }
  const host = new URL(res.url).hostname.toLowerCase();
  const onEmployerSite = [...employerHosts].some((h) => host === h || host.endsWith(`.${h}`));
  const byEmployer = ad.employer !== null && nameSimilarity(ad.employer, role.company) >= NAME_MATCH;
  if (!onEmployerSite && !byEmployer) {
    log("rejected (employer)");
    return { ok: false, reason: "not shown to be the employer's ad", transient: false, score: ad.score };
  }
  if (ad.inAustralia === false) {
    log("rejected (place)");
    return { ok: false, reason: "the ad is outside Australia", transient: false, score: ad.score };
  }
  if (ad.inAustralia === null && !role.placeKnown) {
    log("rejected (place)");
    return { ok: false, reason: "neither the list nor the ad places it in Australia", transient: false, score: ad.score };
  }
  if (!placesAgree(role, ad)) {
    log("rejected (place)");
    return { ok: false, reason: "the ad is in another state", transient: false, score: ad.score };
  }
  log("accepted");
  return { ok: true, ad };
}

// The ad's fields from its JSON-LD JobPosting, else its <h1> or <title>. Every field is cleaned text except the
// description, kept as the employer's HTML for jobDescription to turn into text.
export function readAd(html: string, url: string): VerifiedAd | null {
  const posting = jobPostings(html)[0];
  const text = (value: unknown) => (typeof value === "string" && cleanText(value) ? cleanText(value) : null);
  const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const pageTitle = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  // "Graduate Analyst | Careers at Acme" -> "Graduate Analyst": a page title's first part is the role.
  const title = text(posting?.title) ?? text(heading) ?? text(pageTitle?.split(/\s+[|–—-]\s+/)[0]);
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
    inAustralia: place ? place.country === "Australia" : null,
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
