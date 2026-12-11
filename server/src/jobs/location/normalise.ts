import { createRequire } from "node:module";
import countries from "i18n-iso-countries";

interface Place {
  city: string | null;
  state: string | null; // full name, e.g. "New South Wales"
  country: "Australia" | null; // null = not in Australia
  morePlaces?: number; // how many other places in Australia the job is in, when it's in more than one
}

interface LocationCandidate {
  address?: string | null; // structured address
  text?: string | null; // free text
}

export const MAX_LISTED_PLACES = 50;

export function placeJob(
  {
    locations: listed,
    offices = [],
    placeCount,
  }: {
    locations: LocationCandidate[];
    offices?: LocationCandidate[];
    placeCount?: number; // how many places the board says the job is in, when it counts them without naming them
  },
  companyName?: string,
): Place {
  const locations = listed.length > MAX_LISTED_PLACES ? listed.slice(0, 1) : listed;
  const parsed = [...locations, ...offices].map(
    (candidate) =>
      parseLocation(candidate.address ?? null, companyName) ?? // address first
      parseLocation(candidate.text ?? null, companyName), // text only if the address says nothing
  );
  const parsedOffices = parsed.splice(locations.length);
  const own = parsed.find(isPlace);
  const office = parsedOffices.find(isPlace);
  const foreignOffice = parsedOffices.includes(ELSEWHERE);

  let place: AustralianPlace | undefined;
  if (own) {
    place = own.bareSuburb && !office && foreignOffice ? undefined : own; // weak suburb loses to all-foreign offices
    if (place && !place.city && !place.state) place = { ...place, ...placeInWords(locations) };
  } else if (!parsed.includes(ELSEWHERE)) {
    // Own location says nothing ("Remote") or is a namesake ("York"): an Australian office places it, but not a namesake
    // when an office is abroad.
    place = parsed.includes(NAMESAKE) && foreignOffice ? undefined : office;
  }

  if (!place) return { city: null, state: null, country: null };
  // The other Australian cities a job lists besides the one it's placed in, or the board's own count of its places.
  const city = place.city?.toLowerCase();
  const others = new Set(parsed.flatMap((p) => (isPlace(p) && p.city && p.city.toLowerCase() !== city ? [p.city.toLowerCase()] : [])));
  const more = place !== own ? 0 : placeCount !== undefined ? Math.max(0, placeCount - 1) : others.size;
  return { city: place.city, state: place.state, country: "Australia", ...(more > 0 ? { morePlaces: more } : {}) };
}

// Whether a place is clearly outside Australia ("Prato, Italy", "Kuala Lumpur, Malaysia").
export function saysElsewhere(text: string | null): boolean {
  return parseLocation(text) === ELSEWHERE;
}

export function explicitlyAustralian(text: string | null): boolean {
  const parsed = parseLocation(text);
  return isPlace(parsed) && parsed.named;
}

export function joinAddress(...parts: unknown[]): string | null {
  return parts.filter((part): part is string => typeof part === "string" && part.trim() !== "").join(", ") || null;
}

interface AustralianPlace {
  city: string | null;
  state: string | null;
  bareSuburb: boolean; // only a small place name: weak evidence
  named: boolean;
}

const ELSEWHERE = "elsewhere"; // clearly outside Australia
const UNCONFIRMED = "unconfirmed"; // ambiguous state code, unconfirmed ("Bellevue, WA")
const NAMESAKE = "namesake"; // Australian name that's bigger overseas ("York")

type Parsed = AustralianPlace | typeof ELSEWHERE | typeof UNCONFIRMED | typeof NAMESAKE | null;

function isPlace(parsed: Parsed): parsed is AustralianPlace {
  return typeof parsed === "object" && parsed !== null;
}

// The locations a text lists ("Singapore / Sydney" -> two), untrimmed, from its first 500 characters: longer than any
// real location. Some patterns below backtrack in time quadratic to the text, so a board's 100,000 character location
// ("Sydney", 100,000 spaces, "NSW") blocked the worker for minutes.
function pieces(text: string): string[] {
  return text
    .slice(0, 500)
    .split(/[/|;]|\s+or\s+/i)
    .filter((piece) => piece.trim() !== "");
}

function parseLocation(text: string | null, companyName?: string): Parsed {
  if (!text) return null;
  const company = toKey(companyName ?? "").replace(/[^a-z0-9]/g, "");
  const locations = pieces(text).map((location) => location.trim());

  let results = locations.map((location) => parseOneLocation(location, company, true));
  // A foreign location in the list: re-parse strictly.
  if (results.includes(ELSEWHERE)) results = locations.map((location) => parseOneLocation(location, company, false));

  const australian = results.find(isPlace);
  if (australian) return australian; // any Australian location wins
  if (results.includes(ELSEWHERE) || results.includes(UNCONFIRMED)) return ELSEWHERE;
  return results.includes(NAMESAKE) ? NAMESAKE : null;
}

function parseOneLocation(
  text: string,
  company: string,
  trustRegionCodes: boolean, // false when the same text lists a clearly foreign location
): Parsed {
  const split = splitParts(text);
  if (split === ELSEWHERE) return ELSEWHERE;
  const { parts, postcode } = split;

  const regions = parts.map(regionOf);
  const regionCount = regions.filter((region) => region !== null).length;
  const lastRegion = regions.at(-1);
  if (regionCount === 1 && lastRegion && lastRegion !== "AU") return ELSEWHERE; // "Perth, Scotland"
  const firstRegion = regions[0];
  if (regionCount === 1 && firstRegion && firstRegion !== "AU" && (/^[A-Z]{2,3}$/.test(parts[0]!) || /^[^,(:]+?\s+[-–]\s/.test(text)))
    return ELSEWHERE; // "FL - Melbourne"

  let state: State | undefined;
  let ambiguousState: (State & { kind: AmbiguityKind }) | undefined;
  let namesAustralia = false;
  let namesElsewhere = false;
  let namesForeignRegion = false;
  let namesForeignState = false;
  const cityKeys: string[] = [];

  for (const [i, part] of parts.entries()) {
    const key = toKey(part);
    const uncompassed = key.replace(/^(north|south|east|west)\s+|\s+(north|south|east|west)$/, ""); // "dandenong south" -> "dandenong"
    const next = regions[i + 1];
    if (regions[i] === "AU") namesAustralia = true;
    else if (regions[i]) {
      namesElsewhere = true;
      namesForeignRegion = true;
      if (foreignRegions.has(key)) namesForeignState = true;
    } else if (next && next !== "AU")
      continue; // belongs to the foreign region after it
    else if (AMBIGUOUS_STATES.has(key)) ambiguousState ??= { ...statesByName.get(key)!, kind: AMBIGUOUS_STATES.get(key)! };
    else if (statesByName.has(key)) {
      state ??= statesByName.get(key);
      namesAustralia = true;
    } else if (australianCities.has(key)) cityKeys.push(key);
    else if (biggestElsewhere.has(key))
      namesElsewhere = true; // "Seattle"
    else if (australianCities.has(uncompassed)) cityKeys.push(uncompassed);
    else if (/\baustralia\b/i.test(part)) namesAustralia = true;
  }

  if (namesForeignState && !namesAustralia) return ELSEWHERE;
  if (text.includes(">") && namesElsewhere && !namesAustralia) return ELSEWHERE;

  if (ambiguousState) {
    const inState = cityKeys.some((key) => {
      const city = australianCities.get(key)!.find((c) => c.adminCode === ambiguousState.adminCode);
      if (city === undefined) return false;
      if (ambiguousState.kind === "other") return true;
      return trustRegionCodes && city.population >= (biggestElsewhere.get(key) ?? 0); // WA/SA/NT: city must outsize namesakes
    });
    const statePostcode = postcode !== null && POSTCODES[ambiguousState.name]!.test(postcode);
    if (namesForeignRegion || (namesElsewhere && !namesAustralia) || !(namesAustralia || statePostcode || inState)) return UNCONFIRMED;
    state ??= ambiguousState;
    namesAustralia = true;
  }

  const city = pickCity(cityKeys, state, namesAustralia, parts.length === 1);
  if (!namesAustralia && !city) {
    if (namesElsewhere) return ELSEWHERE;
    return cityKeys.some((key) => (biggestElsewhere.get(key) ?? 0) > australianCities.get(key)![0]!.population) ? NAMESAKE : null;
  }

  const bareSuburb = !namesAustralia && !city!.major;
  if (bareSuburb && parts.length === 1) {
    const name = toKey(parts[0]!).replace(/[^a-z0-9]/g, "");
    // "Atwell" for atwellgroup is the company, not a place
    if (name && (company === name || company.replace(/(group|careers|jobs|australia|au|inc|ltd|pty|hq)$/, "") === name)) return null;
  }

  return {
    city: city?.name ?? null,
    state: (state ?? (city && statesByAdminCode.get(city.adminCode)))?.name ?? null,
    bareSuburb,
    named: namesAustralia,
  };
}

function splitParts(text: string): { parts: string[]; postcode: string | null } | typeof ELSEWHERE {
  if (/\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/.test(text)) return ELSEWHERE; // Canadian postcode

  const parts = text
    .replace(/\(\s*[A-Z]{3}(?:-\d+)?\s*\)/g, "") // airport/office codes: "(AUS)"
    .replace(/#\s*\d+/g, "") // store numbers: "#0126"
    .split(SEPARATORS)
    .map((part) => part.trim().replace(WORK_WORDS_BEFORE, "").replace(WORK_WORDS_AFTER, "").replace(AREA_WORDS_AFTER, "").trim())
    .filter((part) => part !== "");

  let postcode: string | null = null;
  const result: string[] = [];
  const postcodes = text.match(/\b\d{4}\b/g) ?? [];
  const stateWords = parts.flatMap((part) =>
    statesByName.has(toKey(part))
      ? [toKey(part)]
      : part
          .split(/\s+/)
          .filter((word) => /^[A-Z]{2,3}$/.test(word) && statesByName.has(toKey(word)))
          .map(toKey),
  );
  const namesStateFirmly = /\baustralia\b/i.test(text) || stateWords.some((key) => !AMBIGUOUS_STATES.has(key) || key.length > 3);
  const stateByPostcode = stateWords.some((key) => postcodes.some((code) => POSTCODES[statesByName.get(key)!.name]?.test(code)));

  for (const [i, part] of parts.entries()) {
    if (i === 0 && parts.length > 1 && /^\d+$/.test(part)) continue; // leading store/site code
    if (/^\d{5}\s+\S/.test(part) && !/\baustralia\b/i.test(text)) return ELSEWHERE; // "08500 Vic"

    const [, rest, code] = part.match(/^(.*?)\s*\b(\d{4,5})(?:-\d{4})?$/) ?? [undefined, part];
    if (code?.length === 5) return ELSEWHERE; // US ZIP
    if (code) postcode ??= code;
    if (!rest) continue;

    const [, countryCode, afterCode] = rest.match(/^([A-Z]{2,3})\s+(\S.*)$/) ?? [];
    const leadingCountry =
      countryCode &&
      afterCode &&
      !PLACE_ABBREVIATIONS.has(countryCode) &&
      /^[A-Z]{2}$/.test(regionOf(countryCode) ?? "") &&
      (regionOf(countryCode) === "AU" ||
        (!namesStateFirmly &&
          !australianCities.has(toKey(rest)) &&
          !australianCities.has(toKey(rest.replace(/\s+\S+$/, ""))) &&
          (!stateByPostcode ||
            [afterCode, afterCode.replace(/\s+\S+$/, "")].some(
              (place) =>
                (regionOf(place) !== null && regionOf(place) !== "AU") ||
                (biggestElsewhere.has(toKey(place)) && !australianCities.has(toKey(place))),
            )))) &&
      !AMBIGUOUS_STATES.has(toKey(countryCode));
    if (leadingCountry) result.push(countryCode);
    const unprefixed = leadingCountry ? afterCode! : rest;
    const [, cityBeforeState, fullState, countryAfterState] = unprefixed.match(MULTIWORD_STATE_AFTER) ?? [];
    if (cityBeforeState && australianCities.has(toKey(cityBeforeState))) {
      result.push(cityBeforeState, fullState!, ...(countryAfterState ? ["Australia"] : []));
      continue;
    }
    const [, beforeCountry] = (statesByName.has(toKey(unprefixed)) ? null : unprefixed.match(/^(.+)\s+australia$/i)) ?? []; // "Richmond VIC Australia"
    const local = beforeCountry ?? unprefixed;
    const [, place, lastWord] = local.match(/^(.+)\s+(\S+)$/) ?? []; // "Sydney NSW"
    const splitsState =
      place !== undefined &&
      statesByName.has(toKey(lastWord!)) &&
      (lastWord!.length <= 3 || australianCities.has(toKey(place)) || regionOf(place) === "AU");

    result.push(...(splitsState ? [place, lastWord!] : [local]), ...(beforeCountry ? ["Australia"] : []));
  }
  return { parts: result, postcode };
}

const MAX_PLACE_WORDS = 4;

function placeInWords(locations: LocationCandidate[]): { city: string | null; state: string | null } {
  let state: State | undefined;
  const cities: { key: string; cities: City[] }[] = [];
  const suburbs: string[] = [];
  for (const piece of locations.flatMap(({ address, text }) => [...pieces(address ?? ""), ...pieces(text ?? "")])) {
    if (typeof parseOneLocation(piece.trim(), "", false) === "string") continue; // elsewhere, unconfirmed or a namesake
    for (const segment of piece.split(SEPARATORS)) {
      const key = toKey(segment)
        .replace(/^.*\bat\s+/, "")
        .replace(/\s+(campus|office|warehouse|store|plant|branch|hospital|airport|community|depot|site|centre|center)$/, "");
      if (australianCities.has(key)) suburbs.push(key);
    }
    const words = piece.split(/[^\p{L}']+/u).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      for (let n = Math.min(MAX_PLACE_WORDS, words.length - i); n >= 1; n--) {
        const key = toKey(words.slice(i, i + n).join(" "));
        const named = statesByName.get(key);
        const found = australianCities.get(key);
        if (!named && !found) continue;
        if (named) state ??= named;
        else cities.push({ key, cities: found! });
        i += n - 1;
        break;
      }
    }
  }
  if (state) {
    const city = cities.flatMap((hit) => hit.cities).find((c) => c.adminCode === state.adminCode);
    return { city: city?.name ?? null, state: state.name };
  }
  for (const hit of cities) {
    const city = hit.cities[0]!;
    if (city.population >= MAJOR_CITY_POPULATION && city.population >= (biggestElsewhere.get(hit.key) ?? 0))
      return { city: city.name, state: statesByAdminCode.get(city.adminCode)?.name ?? null };
  }
  for (const key of suburbs) {
    const found = australianCities.get(key)!;
    const city = found[0]!;
    if (found.every((c) => c.adminCode === city.adminCode) && city.population >= (biggestElsewhere.get(key) ?? 0))
      return { city: city.name, state: statesByAdminCode.get(city.adminCode)?.name ?? null };
  }
  return { city: null, state: null };
}

function pickCity(
  cityKeys: string[],
  state: State | undefined,
  namesAustralia: boolean,
  wholeLocation: boolean,
): (City & { major: boolean }) | undefined {
  for (const key of cityKeys) {
    const cities = australianCities.get(key)!;
    const city = state ? cities.find((c) => c.adminCode === state.adminCode) : cities[0]; // in the named state, else biggest
    if (!city) continue;
    const elsewhere = biggestElsewhere.get(key);
    const major = city.population >= MAJOR_CITY_POPULATION && city.population >= (elsewhere ?? 0);
    if (namesAustralia || major || (elsewhere === undefined && wholeLocation)) return { ...city, major };
  }
  return undefined;
}

function regionOf(part: string): string | null {
  const key = toKey(part);
  if (AMBIGUOUS_STATES.has(key)) return null; // decided in parseOneLocation
  if (UK_NATIONS.has(key)) return "GB";
  if (/^[a-z]+shire$/.test(key)) return "GB"; // no Australian place ends in -shire
  const code =
    countries.getAlpha2Code(part, "en") ??
    (part.length === 3 ? countries.toAlpha2(part) : undefined) ??
    (part.length === 2 && countries.isValid(part) ? part.toUpperCase() : undefined);
  if (code) return code;
  return foreignRegions.has(key) || FOREIGN_WORLD_REGIONS.has(key) ? "foreign region" : null;
}

// Whether text (any case) is the name of an Australian city or town, so a title's place part ("cook | bannockburn") can
// be told from its role (signals.ts: cleanTitle).
export function isTownName(text: string): boolean {
  return townNames.has(townKey(text));
}

function townKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
}

function toKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "") // strip accents
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

interface State {
  name: string; // "New South Wales"
  adminCode: string; // GeoNames state code, e.g. "02"
}

interface City {
  name: string;
  adminCode: string;
  population: number;
}

const MAJOR_CITY_POPULATION = 60_000;

const WORK_WORDS = "remote|hybrid|on-?site|in-?office|office|hq|headquarters";
const WORK_WORDS_BEFORE = new RegExp(`^(${WORK_WORDS})\\b[\\s\\-–]*`, "i");
const WORK_WORDS_AFTER = new RegExp(`[\\s\\-–]*\\b(${WORK_WORDS})$`, "i");
// "Sydney CBD Area", "Camperdown Campus", "Parramatta Region": the place is the words before.
const AREA_WORDS_AFTER = /(\s+(cbd|area|campus|metro|region))+$/i;

type AmbiguityKind = "region" | "other"; // region: also a US/Canadian/Saudi code; other: also a town or code

const AMBIGUOUS_STATES = new Map<string, AmbiguityKind>([
  ["wa", "region"], // Washington
  ["sa", "region"], // Saudi Arabia, South America
  ["nt", "region"], // Northwest Territories
  ["act", "other"], // office codes
  ["tas", "other"],
  ["vic", "other"], // Vic, Catalonia
  ["victoria", "other"], // Victoria BC, Hong Kong, Texas
]);

const POSTCODES: Record<string, RegExp> = {
  "Western Australia": /^(6\d{3}|0872)$/,
  "South Australia": /^(5\d{3}|0872)$/,
  "Northern Territory": /^(0[89]\d{2})$/,
  "Australian Capital Territory": /^(02\d{2}|260\d|261[0-8]|29[01]\d|2920)$/,
  Tasmania: /^7\d{3}$/,
  Victoria: /^[38]\d{3}$/,
};

const SEPARATORS = /[,():>]|\s+[-–]\s*|\s*[-–]\s+/;
const PLACE_ABBREVIATIONS = new Set(["ST", "MT", "PT"]);
const MULTIWORD_STATE_AFTER =
  /^(.+?)\s+(new south wales|western australia|south australia|northern territory|australian capital territory)(\s+australia)?$/i;

const UK_NATIONS = new Set(["england", "scotland", "wales", "northern ireland"]);

// APAC left out: it may include Australia.
const FOREIGN_WORLD_REGIONS = new Set(
  ["europe", "emea", "latam", "latin america", "north america", "south america", "americas", "africa", "middle east"],
);

const require = createRequire(import.meta.url);

const statesByName = new Map<string, State>(); // "nsw" / "new south wales" -> New South Wales
const statesByAdminCode = new Map<string, State>();
for (const row of require("iso3166-2-db/regions/AU/en.json") as { name: string; iso: string; admin: string }[]) {
  const state = { name: row.name, adminCode: row.admin };
  statesByName.set(toKey(row.name), state);
  statesByName.set(toKey(row.iso), state);
  statesByAdminCode.set(row.admin, state);
}

const foreignRegions = new Set<string>(); // US states and Canadian provinces, except WA and NT
for (const country of ["US", "CA"]) {
  for (const row of require(`iso3166-2-db/regions/${country}/en.json`) as { name: string; iso: string }[]) {
    if (row.iso === "WA" || row.iso === "NT") continue;
    foreignRegions.add(toKey(row.name));
    foreignRegions.add(toKey(row.iso));
  }
}

const australianCities = new Map<string, City[]>(); // "perth" -> [Perth WA, Perth TAS], biggest first
const townNames = new Set<string>(); // every Australian city and town's name in lower case words: "st kilda"
const biggestElsewhere = new Map<string, number>(); // "richmond" -> population of the biggest overseas Richmond
for (const row of require("all-the-cities") as (City & { altName: string; country: string })[]) {
  if (row.country === "AU" && statesByAdminCode.has(row.adminCode)) townNames.add(townKey(row.name));
  for (const key of new Set([toKey(row.name), toKey(row.altName)])) {
    if (!key) continue;
    const city = { name: row.name, adminCode: row.adminCode, population: row.population };
    if (row.country === "AU") australianCities.set(key, [...(australianCities.get(key) ?? []), city]);
    else biggestElsewhere.set(key, Math.max(biggestElsewhere.get(key) ?? 0, row.population));
  }
}
for (const cities of australianCities.values()) cities.sort((a, b) => b.population - a.population);
