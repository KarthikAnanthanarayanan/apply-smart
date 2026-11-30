import { createRequire } from "node:module";
import countries from "i18n-iso-countries";

// Where a job is. Apply Smart only covers Australia, so country is "Australia", or null for anywhere else or unknown.
interface Place {
  city: string | null;
  state: string | null; // full name: "New South Wales"
  country: "Australia" | null;
}

// One place a job is listed at: its structured address ("Sydney, New South Wales, Australia") and/or its free text.
interface LocationCandidate {
  address?: string | null;
  text?: string | null;
}

// Where a job is, from the candidates its fetcher extracted, most reliable first. locations are the job's primary
// then secondary locations; offices are the organisation's offices the job is attached to.
//   - A candidate's structured address decides when it names a place; its free text counts only when the address
//     doesn't, so a foreign address isn't overridden by vaguer text like "Melbourne".
//   - The first Australian location wins.
//   - Offices count only when no location names a place ("Remote", "Multiple"), and then any Australian office does.
//     A location that's an Australian name for a bigger place elsewhere ("York") takes offices only when none is
//     outside Australia.
//   - A bare suburb ("Heritage Park") loses to offices that are all outside Australia ("Irvine, California").
export function placeJob(
  {
    locations,
    offices = [],
  }: { locations: LocationCandidate[]; offices?: LocationCandidate[] },
  companyName?: string,
): Place {
  const parse = (candidate: LocationCandidate) =>
    parseLocation(candidate.address ?? null, companyName) ??
    parseLocation(candidate.text ?? null, companyName);

  const own = firstAustralian(locations, parse);
  const office = firstAustralian(offices, parse);
  const foreignOffice = offices.some((o) => parse(o) === ELSEWHERE);
  let place: AustralianPlace | null;
  if (own) {
    place = own.bareSuburb && !office && foreignOffice ? null : own;
  } else {
    const parsed = locations.map(parse);
    if (parsed.some((p) => p !== null && p !== NAMESAKE)) place = null;
    // "York" with offices in Manchester and Sydney is York in England.
    else if (parsed.includes(NAMESAKE)) place = foreignOffice ? null : office;
    else place = office;
  }
  return place
    ? { city: place.city, state: place.state, country: "Australia" }
    : { city: null, state: null, country: null };
}

// The full name of an Australian state or territory from its name or code, in any case: "nsw" -> "New South Wales".
export function australianStateName(value: string): string | null {
  return statesByName.get(toKey(value))?.name ?? null;
}

// ("Sydney", null, "Australia") -> "Sydney, Australia". null when there are no parts.
export function joinAddress(...parts: unknown[]): string | null {
  const text = parts
    .filter(
      (part): part is string => typeof part === "string" && part.trim() !== "",
    )
    .join(", ");
  return text || null;
}

// --- Parsing one location's text ---

interface AustralianPlace {
  city: string | null;
  state: string | null;
  // Placed only by a small place name found nowhere else ("Ultimo"), with no state or "Australia".
  bareSuburb: boolean;
}

// The text names somewhere outside Australia, so no other field should be tried.
const ELSEWHERE = "elsewhere";
// The text's only state is one of AMBIGUOUS_STATES and nothing confirms it's the Australian one ("Bellevue, WA",
// "Victoria"). Read as ELSEWHERE, except that it doesn't make the rest of a list untrusted the way a foreign place does.
const UNCONFIRMED = "unconfirmed";
// The text is only an Australian place name that a bigger place outside Australia also has: "York".
const NAMESAKE = "namesake";

type Parsed = AustralianPlace | typeof ELSEWHERE | typeof UNCONFIRMED | typeof NAMESAKE | null;

function firstAustralian<T>(
  items: T[],
  parse: (item: T) => Parsed,
): AustralianPlace | null {
  for (const item of items) {
    const place = parse(item);
    if (typeof place === "object" && place !== null) return place;
  }
  return null;
}

// The Australian place a text names, ELSEWHERE when it names a place outside Australia, or null when it doesn't say.
// A text listing several locations is Australian when any one of them is.
//   "Sydney, NSW" -> Sydney, New South Wales        "Perth, WA" / "Atwell, WA 6164" / "Adelaide, SA" -> that state
//   "Singapore OR Sydney" / "Hong Kong, Sydney" / "Australia; Santa Clara, CA" -> Australian
//   "Seattle, WA" / "Riyadh, SA" / "Melbourne, FL" / "Victoria, BC" / "Perth, Scotland" / "Victoria" -> ELSEWHERE
//   "Remote" / "APAC" / "Clayton" / "Atwell" (company atwellgroup) -> null
function parseLocation(text: string | null, companyName?: string): Parsed {
  if (!text) return null;
  const company = toKey(companyName ?? "").replace(/[^a-z0-9]/g, "");
  const locations = text
    .split(/[/|;]|\s+or\s+/i)
    .map((location) => location.trim())
    .filter((location) => location !== "");

  let results = locations.map((location) =>
    parseOneLocation(location, company, true),
  );
  // WA, SA or NT next to a location that's clearly elsewhere needs "Australia" or a postcode:
  // "New York, NY / Sunnyvale, CA / Bellevue, WA".
  if (results.includes(ELSEWHERE)) {
    results = locations.map((location) =>
      parseOneLocation(location, company, false),
    );
  }
  const australian = results.find(
    (result) => result !== null && result !== ELSEWHERE && result !== UNCONFIRMED && result !== NAMESAKE,
  );
  if (australian) return australian;
  if (results.includes(ELSEWHERE) || results.includes(UNCONFIRMED)) return ELSEWHERE;
  return results.includes(NAMESAKE) ? NAMESAKE : null;
}

// One location: "Sydney, NSW", "AU: Melbourne", "Australia- Sydney", "Sydney Office".
// trustRegionCodes is false when another location in the same list is clearly elsewhere (see parseLocation).
function parseOneLocation(
  text: string,
  company: string,
  trustRegionCodes: boolean,
): Parsed {
  const split = splitParts(text);
  if (split === ELSEWHERE) return ELSEWHERE;
  const { parts, postcode } = split;

  // Countries, US states and Canadian provinces: "UK", "TX", "Ohio", "BC". One at the end is an address every
  // earlier part belongs to ("Perth, Scotland"). Otherwise the parts are a list ("Hong Kong, Sydney"), and a place
  // directly followed by a foreign one belongs to it ("Melbourne, Florida, United States").
  const regions = parts.map(regionOf);
  const regionCount = regions.filter((region) => region !== null).length;
  const lastRegion = regions.at(-1);
  if (regionCount === 1 && lastRegion && lastRegion !== "AU") return ELSEWHERE;
  // So is a region code before the place: "FL - Melbourne", "BC - Victoria", "UK - London Victoria".
  const firstRegion = regions[0];
  if (
    regionCount === 1 &&
    firstRegion &&
    firstRegion !== "AU" &&
    /^[A-Z]{2,3}$/.test(parts[0]!)
  )
    return ELSEWHERE;

  let state: State | undefined;
  let ambiguousState: (State & { kind: AmbiguityKind }) | undefined; // confirmed below
  let namesAustralia = false;
  let namesElsewhere = false;
  const cityKeys: string[] = [];
  parts.forEach((part, i) => {
    const key = toKey(part);
    const next = regions[i + 1];
    if (regions[i] === "AU") namesAustralia = true;
    else if (regions[i]) namesElsewhere = true;
    else if (next && next !== "AU")
      return; // belongs to the foreign region after it
    else if (AMBIGUOUS_STATES.has(key))
      ambiguousState ??= { ...statesByName.get(key)!, kind: AMBIGUOUS_STATES.get(key)! };
    else if (statesByName.has(key)) {
      state ??= statesByName.get(key);
      namesAustralia = true;
    } else if (australianCities.has(key)) cityKeys.push(key);
    else if (biggestElsewhere.has(key))
      namesElsewhere = true; // "Seattle", unless also "Sydney"
    else if (australianCities.has(withoutCompass(key)))
      cityKeys.push(withoutCompass(key)); // "Dandenong South"
    else if (/\baustralia\b/i.test(part)) namesAustralia = true; // "home-based in Southern Australia"
  });

  // An ambiguous state or territory is the Australian one only when the text also says Australia, has one of its
  // postcodes, or names an Australian place in it, and nothing in the text is clearly foreign. Otherwise it's
  // Washington, Saudi Arabia, the Northwest Territories, Vic in Catalonia, Victoria in British Columbia, or a code:
  // "Lakewood, WA 1081" ends in a store number, "ACT - Amsterdam - Acanthus" is an ING office.
  if (ambiguousState) {
    const { kind } = ambiguousState;
    // A US, Canadian or Saudi region code after a place ("Bellevue, WA") is confirmed only by an Australian place at
    // least as big as any namesake ("Perth, WA"), and not at all in a list with foreign locations.
    const inState = cityKeys.some((key) => {
      const city = australianCities.get(key)!.find((c) => c.adminCode === ambiguousState!.adminCode);
      if (city === undefined) return false;
      if (kind === "other") return true;
      return trustRegionCodes && city.population >= (biggestElsewhere.get(key) ?? 0);
    });
    const statePostcode = postcode !== null && POSTCODES[ambiguousState.name]!.test(postcode);
    if (namesElsewhere || !(namesAustralia || statePostcode || inState)) return UNCONFIRMED;
    state ??= ambiguousState;
    namesAustralia = true;
  }

  const city = pickCity(cityKeys, state, namesAustralia, parts.length === 1);
  if (!namesAustralia && !city) {
    if (namesElsewhere) return ELSEWHERE;
    return cityKeys.some(biggerElsewhere) ? NAMESAKE : null;
  }

  const bareSuburb = !namesAustralia && !city!.major;
  // A small place that's just the company's name isn't where the job is: "Atwell" for atwellgroup.
  // A major city never is rejected this way: "Sydney" for sydneywater.
  if (bareSuburb && parts.length === 1 && isCompanyName(parts[0]!, company))
    return null;
  return {
    city: city?.name ?? null,
    state:
      (state ?? (city && statesByAdminCode.get(city.adminCode)))?.name ?? null,
    bareSuburb,
  };
}

// Splits a location into its parts, dropping office codes, store numbers, work arrangements and postcodes:
// "Sydney NSW 2000 (SYD-01) - Hybrid" -> ["Sydney", "NSW"]. A US ZIP or Canadian postcode makes it ELSEWHERE.
function splitParts(
  text: string,
): { parts: string[]; postcode: string | null } | typeof ELSEWHERE {
  if (/\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/.test(text)) return ELSEWHERE; // "Victoria, BC V9B 5E3"
  const parts = text
    .replace(/\(\s*[A-Z]{3}(?:-\d+)?\s*\)/g, "") // "Austin (AUS)" is an airport, not Australia
    .replace(/#\s*\d+/g, "") // "Melbourne, FL #0126" is a store number
    .split(/[,():]|\s+[-–]\s*|\s*[-–]\s+/)
    .map((part) =>
      part
        .trim()
        .replace(WORK_WORDS_BEFORE, "")
        .replace(WORK_WORDS_AFTER, "")
        .trim(),
    )
    .filter((part) => part !== "");

  let postcode: string | null = null;
  const result: string[] = [];
  for (const [i, part] of parts.entries()) {
    // A number before the place is a store or site code, not a postcode: "0257 - Spokane East, WA".
    if (i === 0 && parts.length > 1 && /^\d+$/.test(part)) continue;
    // A 5-digit postcode before the place is European: "08500 Vic" is Vic in Catalonia, not Victoria.
    if (/^\d{5}\s+\S/.test(part) && !/\baustralia\b/i.test(text)) return ELSEWHERE;
    const [, rest, code] = part.match(/^(.*?)\s*\b(\d{4,5})(?:-\d{4})?$/) ?? [
      undefined,
      part,
    ];
    if (code?.length === 5) return ELSEWHERE;
    if (code) postcode ??= code;
    if (!rest) continue;
    // "Richmond VIC Australia" -> ["Richmond VIC", "Australia"], then "Sydney NSW" -> ["Sydney", "NSW"]
    const [, beforeCountry] = rest.match(/^(.+)\s+australia$/i) ?? [];
    const local = beforeCountry ?? rest;
    // A full state name only after a known city or "AU": "Geelong Victoria", "AU Queensland", not "Sunrise of
    // Victoria" (a care home's name).
    const [, place, lastWord] = local.match(/^(.+)\s+(\S+)$/) ?? [];
    const splitsState =
      place !== undefined &&
      statesByName.has(toKey(lastWord!)) &&
      (lastWord!.length <= 3 ||
        australianCities.has(toKey(place)) ||
        regionOf(place) === "AU");
    result.push(
      ...(splitsState ? [place, lastWord!] : [local]),
      ...(beforeCountry ? ["Australia"] : []),
    );
  }
  return { parts: result, postcode };
}

// The city among the named ones: in the named state if there is one, otherwise the biggest. With no state or
// "Australia" in the text it must be a major city and the biggest place with that name ("Perth" stays, "Richmond"
// goes), or the whole location and found only in Australia ("Ultimo").
function pickCity(
  cityKeys: string[],
  state: State | undefined,
  namesAustralia: boolean,
  wholeLocation: boolean,
): (City & { major: boolean }) | undefined {
  for (const key of cityKeys) {
    const cities = australianCities.get(key)!;
    const city = state
      ? cities.find((c) => c.adminCode === state.adminCode)
      : cities[0];
    if (!city) continue;
    const elsewhere = biggestElsewhere.get(key);
    const major =
      city.population >= MAJOR_CITY_POPULATION &&
      city.population >= (elsewhere ?? 0);
    if (namesAustralia || major || (elsewhere === undefined && wholeLocation))
      return { ...city, major };
  }
  return undefined;
}

// "AU", "Australia", "UK", "TX", "Ohio", "EMEA" -> "AU", "AU", "GB", and "foreign region" for the rest.
// null when the part isn't a country or region.
function regionOf(part: string): string | null {
  const key = toKey(part);
  // An ambiguous state, not a country or region: "SA" is South Australia, Saudi Arabia or South America, and
  // parseOneLocation decides which.
  if (AMBIGUOUS_STATES.has(key)) return null;
  if (UK_NATIONS.has(key)) return "GB";
  if (/^[a-z]+shire$/.test(key)) return "GB"; // "Perth, Perthshire"; no Australian place ends in -shire
  const code =
    countries.getAlpha2Code(part, "en") ??
    (part.length === 3 ? countries.toAlpha2(part) : undefined) ??
    (part.length === 2 && countries.isValid(part)
      ? part.toUpperCase()
      : undefined);
  if (code) return code;
  return foreignRegions.has(key) || FOREIGN_WORLD_REGIONS.has(key)
    ? "foreign region"
    : null;
}

// Whether the place is the company's whole name, with or without a board-id suffix: "Atwell" for atwellgroup.
function isCompanyName(place: string, company: string): boolean {
  const key = toKey(place).replace(/[^a-z0-9]/g, "");
  return (
    key !== "" &&
    (company === key || company.replace(COMPANY_ID_SUFFIX, "") === key)
  );
}

function biggerElsewhere(key: string): boolean {
  return (biggestElsewhere.get(key) ?? 0) > australianCities.get(key)![0]!.population;
}

// Suburbs missing from the city data are often a known place plus a direction: "dandenong south" -> "dandenong".
function withoutCompass(key: string): string {
  return key.replace(
    /^(north|south|east|west)\s+|\s+(north|south|east|west)$/,
    "",
  );
}

// Lowercase, without accents or full stops: "Zürich" -> "zurich", "D.C." -> "dc".
function toKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// --- Place data ---

interface State {
  name: string; // "New South Wales"
  adminCode: string; // GeoNames code that cities use for their state: "02"
}

interface City {
  name: string;
  adminCode: string;
  population: number;
}

// A place named on its own, with no state or "Australia", must be at least this big (capitals and large regional
// centres), unless it's the whole location and no place outside Australia has the name ("Ultimo").
const MAJOR_CITY_POPULATION = 60_000;

const WORK_WORDS = "remote|hybrid|on-?site|in-?office|office|hq|headquarters";
const WORK_WORDS_BEFORE = new RegExp(`^(${WORK_WORDS})\\b[\\s\\-–]*`, "i");
const WORK_WORDS_AFTER = new RegExp(`[\\s\\-–]*\\b(${WORK_WORDS})$`, "i");

// "region": also a US, Canadian or Saudi region code written after a place, so an Australian place confirms it
// only when it's at least as big as its namesakes ("Bellevue, WA" is Washington, "Perth, WA" isn't).
// "other": also a town, a city or a code, so any Australian place in the state confirms it ("Richmond VIC").
type AmbiguityKind = "region" | "other";

// Australian state and territory names that also name somewhere else, by key:
//   WA  Washington          SA  Saudi Arabia, South America          NT  Canada's Northwest Territories
//   ACT office and building codes ("ACT - Amsterdam - Acanthus")     TAS  abbreviations and codes
//   VIC Vic in Catalonia ("08500 Vic"), Victoria in British Columbia
//   Victoria  Victoria in British Columbia, Hong Kong, Texas and the Seychelles
// NSW, QLD and the other full names are only ever Australian.
const AMBIGUOUS_STATES = new Map<string, AmbiguityKind>([
  ["wa", "region"],
  ["sa", "region"],
  ["nt", "region"],
  ["act", "other"],
  ["tas", "other"],
  ["vic", "other"],
  ["victoria", "other"],
]);

// Postcodes of the ambiguous states; 0872 is shared by remote parts of WA, SA and the NT.
const POSTCODES: Record<string, RegExp> = {
  "Western Australia": /^(6\d{3}|0872)$/,
  "South Australia": /^(5\d{3}|0872)$/,
  "Northern Territory": /^(0[89]\d{2})$/,
  "Australian Capital Territory": /^(02\d{2}|260\d|261[0-8]|29[01]\d|2920)$/,
  Tasmania: /^7\d{3}$/,
  Victoria: /^[38]\d{3}$/,
};

// The UK's nations aren't ISO countries, so "Perth, Scotland" would otherwise read as Perth WA.
const UK_NATIONS = new Set([
  "england",
  "scotland",
  "wales",
  "northern ireland",
]);

// World regions that can't be Australia. "APAC" and "Asia Pacific" are left out on purpose: they may include it.
const FOREIGN_WORLD_REGIONS = new Set([
  "europe",
  "emea",
  "latam",
  "latin america",
  "north america",
  "south america",
  "americas",
  "africa",
  "middle east",
]);

// Suffixes a board id adds to a company's name: "atwellgroup", "acmecareers", "acmeau".
const COMPANY_ID_SUFFIX = /(group|careers|jobs|australia|au|inc|ltd|pty|hq)$/;

const require = createRequire(import.meta.url);

// Australian states by full name or code: "nsw" and "new south wales" -> New South Wales.
const statesByName = new Map<string, State>();
const statesByAdminCode = new Map<string, State>();
for (const row of require("iso3166-2-db/regions/AU/en.json") as {
  name: string;
  iso: string;
  admin: string;
}[]) {
  const state = { name: row.name, adminCode: row.admin };
  statesByName.set(toKey(row.name), state);
  statesByName.set(toKey(row.iso), state);
  statesByAdminCode.set(row.admin, state);
}

// US states and Canadian provinces by code or name: "tx", "texas", "bc", "british columbia".
// WA is left out (also Western Australia) and so is NT (also the Northern Territory).
const foreignRegions = new Set<string>();
for (const country of ["US", "CA"]) {
  for (const row of require(`iso3166-2-db/regions/${country}/en.json`) as {
    name: string;
    iso: string;
  }[]) {
    if (row.iso === "WA" || row.iso === "NT") continue;
    foreignRegions.add(toKey(row.name));
    foreignRegions.add(toKey(row.iso));
  }
}

// Australian cities by name, biggest first: "perth" -> [Perth WA, Perth TAS]. For every other city name, the
// population of the biggest one outside Australia: "richmond" -> 220,289 (Richmond, Virginia).
const australianCities = new Map<string, City[]>();
const biggestElsewhere = new Map<string, number>();
for (const row of require("all-the-cities") as {
  name: string;
  altName: string;
  country: string;
  adminCode: string;
  population: number;
}[]) {
  for (const key of new Set([toKey(row.name), toKey(row.altName)])) {
    if (!key) continue;
    if (row.country === "AU") {
      const city = {
        name: row.name,
        adminCode: row.adminCode,
        population: row.population,
      };
      australianCities.set(key, [...(australianCities.get(key) ?? []), city]);
    } else {
      biggestElsewhere.set(
        key,
        Math.max(biggestElsewhere.get(key) ?? 0, row.population),
      );
    }
  }
}
for (const cities of australianCities.values())
  cities.sort((a, b) => b.population - a.population);
