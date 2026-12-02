import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { normaliseTitle } from "../../../database/queries/titleSynonyms.js";
import { scoringDescription } from "../jobs/ingest/adSections.js";

interface KeyedJob {
  title: string;
  company_name: string;
  city: string | null;
  state: string | null;
  raw_data: unknown;
}

// Lines that differ between copies of one ad posted in several places: where it is, the roster, part-time or casual,
// the pay, and how many positions are open.
const PLACE_LINE =
  /^\W*(job |work |primary |site )?(location|locations|suburb|region|area|based|roster|rostered|availability|available|hours|work hours|working hours|shifts?|days|schedule|employment (status|type)|job type|work type|contract type|status|position type|salary|remuneration|pay|pay rate|rate|wage|package|classification|award|number of (positions|vacancies|roles)( available)?|positions available|vacancies)\b\s*[:：|-]/i;
const STATUS_LINE =
  /^\W*(permanent|casual|full[- ]?time|part[- ]?time|fixed[- ]?term|temporary|contract|maximum term|ongoing)\b[^.]{0,80}$/i;
const PAY_LINE = /\$\s?\d|\b\d+(\.\d+)?\s?(k|p\/?h|p\/?hr|per hour|ph|an hour)\b|\bsuper(annuation)?\b.*\+|\+\s*super\b/i;

// Phrases that only say where a job is, whichever place they name.
const PLACE_PHRASES = [
  /\b(and|&)?\s*(the )?surrounding (areas?|suburbs?|regions?|districts?|towns?|communities)\b/g,
  /\band surrounds\b|\bsurrounds\b/g,
  /\b(based|located|situated|positioned) (in|at|near|out of|across|throughout)\b/g,
  /\bwithin (a )?\d+\s*(km|kms|kilometres|kilometers|minutes?|mins?)\b( (of|from|drive|radius))*/g,
  /\b(cbd|metro area|metropolitan area|northern suburbs|southern suburbs|eastern suburbs|western suburbs|inner city)\b/g,
];

// Regions and areas a job ad names that aren't a city or suburb.
const REGIONS = `gold coast|sunshine coast|central coast|hunter|hunter valley|illawarra|riverina|western sydney|south west sydney|
  north west sydney|northern beaches|inner west|hills district|sutherland shire|mornington peninsula|yarra valley|gippsland|
  barwon|wide bay|darling downs|far north queensland|north queensland|central queensland|south east queensland|fraser coast|
  whitsundays|mid north coast|north coast|south coast|far south coast|northern rivers|new england|central west|far west|
  north west|pilbara|kimberley|goldfields|wheatbelt|great southern|south west|peel|top end|limestone coast|riverland|
  barossa|fleurieu|eyre peninsula|murraylands|north west coast|north east|great western sydney|blue mountains|southern highlands|
  macarthur|tweed|south burnett|western downs|scenic rim|lockyer valley|logan|moreton bay|redlands|ipswich|toowoomba`
  .split(/\s*\|\s*/)
  .map((region) => region.trim());

// State names and abbreviations, the country, and Australian city and suburb names, so a key never depends on where.
// Names that are also everyday words in job ads ("success", "driver", "sale") are left in.
const NOT_PLACES = new Set(
  `success|driver|research|sale|officer|foster|page|prospect|young|cook|plenty|sunshine|vincent|pioneer|banks|holder|
  turner|bright|orange|harvey|phillip|macquarie|the gap|the range|city|hope|home|mission`
    .split("|")
    .map((name) => name.trim()),
);
const STATES = `new south wales|victoria|queensland|western australia|south australia|tasmania|northern territory|
  australian capital territory|nsw|vic|qld|wa|sa|tas|nt|act|australia|australian|aus|au`
  .split(/\s*\|\s*/)
  .map((state) => state.trim());

const require = createRequire(import.meta.url);
const PLACE_NAMES = (() => {
  const names = new Set<string>([...REGIONS, ...STATES]);
  for (const row of require("all-the-cities") as { name: string; altName: string; country: string }[]) {
    if (row.country !== "AU") continue;
    for (const name of [row.name, row.altName]) {
      const key = squash(name ?? "");
      if (key.length >= 3 && !NOT_PLACES.has(key)) names.add(key);
    }
  }
  return names;
})();
let placePattern: RegExp | null = null;
// Words that only lead into a place: "in", "on the", "across".
const INTO_PLACE = "(?:(?:in|on|at|near|around|across|throughout|from|to|of)\\s+(?:the\\s+)?)*";
const placeWith = (names: string[]) => new RegExp(`\\b${INTO_PLACE}(?:${names.map(escape).join("|")})s?\\b`, "g");
// One pattern for every place name, longest first so "north sydney" goes before "sydney", with the words leading into
// it and a possessive ("sydneys").
function placeNames(): RegExp {
  placePattern ??= placeWith([...PLACE_NAMES].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)));
  return placePattern;
}
const POSTCODE = /\b\d{4}\b/g;

// The text with every place taken out: the job's own city and state, any Australian place, region or state, postcodes
// and phrases like "based in" or "& surrounding areas".
function withoutPlaces(text: string, job: Pick<KeyedJob, "city" | "state">): string {
  let squashed = ` ${squash(text)} `;
  for (const phrase of PLACE_PHRASES) squashed = squashed.replace(phrase, " ");
  for (const own of [job.city, job.state]) {
    const key = squash(own ?? "");
    if (key) squashed = squashed.replace(placeWith([key]), " ");
  }
  return squashed.replace(placeNames(), " ").replace(POSTCODE, " ");
}

// The title with the places in it taken out, keeping its punctuation for normaliseTitle: "Registered Nurse - Casual -
// Rockhampton" -> "registered nurse - casual -".
function titleWithoutPlaces(job: KeyedJob): string {
  let title = job.title.toLowerCase().replace(/[’']/g, "");
  for (const own of [job.city, job.state]) {
    const key = own?.trim().toLowerCase();
    if (key) title = title.replace(new RegExp(`\\b${escape(key)}\\b`, "g"), " ");
  }
  return title.replace(placeNames(), " ").replace(POSTCODE, " ").replace(/\s+/g, " ").trim();
}

// The text that decides a score: the ad as Gemini reads it, without the lines that differ between its copies and
// without any place named in it. Spaces are left out too, so a stray break inside a word ("T he") doesn't split a key.
function scoringText(job: KeyedJob): string {
  const lines = scoringDescription(job.raw_data)
    .split("\n")
    .filter((line) => !PLACE_LINE.test(line) && !STATUS_LINE.test(line) && !PAY_LINE.test(line));
  return withoutPlaces(lines.join("\n"), job).replace(/\s+/g, "");
}

// One key for postings Gemini would score the same: the same company, title and ad, wherever and however they're
// offered. Postings sharing a key are scored once.
export function scoringKey(job: KeyedJob): string {
  const title = titleWithoutPlaces(job);
  return createHash("sha256")
    .update(JSON.stringify([squash(job.company_name), squash(normaliseTitle(title)), scoringText(job)]))
    .digest("hex")
    .slice(0, 32);
}

function squash(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
