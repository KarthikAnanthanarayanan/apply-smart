import { createRequire } from "node:module";
import allCities from "all-the-cities";
import countries from "i18n-iso-countries";

// Apply Smart only covers Australian jobs for now.
interface AustralianLocation {
  city: string | null;
  state: string | null;
  country: "Australia";
  // Placed only by a bare small place name found nowhere else ("Ultimo"), so other fields can overrule it.
  bareSuburb?: true;
}

interface State {
  name: string; // "New South Wales"
  adminCode: string; // GeoNames code that cities use for their state: "02"
}

interface City {
  name: string;
  adminCode: string;
  population: number;
}

export const REMOTE_CITY = "Remote";

// Australian states, by full name or abbreviation: "nsw" and "new south wales" -> New South Wales.
const statesByName = new Map<string, State>();
const statesByAdminCode = new Map<string, State>();
const require = createRequire(import.meta.url);
const stateRows = require("iso3166-2-db/regions/AU/en.json") as {
  name: string;
  iso: string;
  admin: string;
}[];
for (const row of stateRows) {
  const state = { name: row.name, adminCode: row.admin };
  statesByName.set(toKey(row.name), state);
  statesByName.set(toKey(row.iso), state);
  statesByAdminCode.set(row.admin, state);
}

// Australian cities by name, biggest first: "perth" -> [Perth WA, Perth TAS].
// For every other city name, the population of the biggest one outside Australia:
// "richmond" -> 220,289 (Richmond, Virginia).
const australianCities = new Map<string, City[]>();
const biggestElsewhere = new Map<string, number>();
for (const row of allCities) {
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
for (const cities of australianCities.values()) {
  cities.sort((a, b) => b.population - a.population);
}

// Australian state codes that also name somewhere else: WA (Washington) and SA (Saudi Arabia). parseLocation
// reads them as the state only when something else in the text confirms Australia.
const AMBIGUOUS_STATE_CODES = new Set(["wa", "sa"]);

// US states and Canadian provinces, by code or name: "tx", "texas", "bc", "british columbia".
// WA is left out (it's also Western Australia) and so is NT (also the Northern Territory).
const foreignRegions = new Set<string>();
for (const country of ["US", "CA"]) {
  const rows = require(`iso3166-2-db/regions/${country}/en.json`) as { name: string; iso: string }[];
  for (const row of rows) {
    if (row.iso === "WA" || row.iso === "NT") continue;
    foreignRegions.add(toKey(row.name));
    foreignRegions.add(toKey(row.iso));
  }
}

// World regions that can't be Australia. "APAC" and "Asia Pacific" are left out on purpose: they may include it.
const FOREIGN_WORLD_REGIONS = new Set(["europe", "emea", "latam", "latin america", "north america", "south america", "americas", "africa", "middle east"]);

// A place named on its own, with no state or "Australia", must be at least this big (capitals and large
// regional centres), unless it's the whole location and no place outside Australia has the name ("Ultimo").
const MAJOR_CITY_POPULATION = 60_000;

// The location names somewhere outside Australia, so callers shouldn't fall back to another field.
export const ELSEWHERE = "elsewhere";

type Parsed = AustralianLocation | typeof ELSEWHERE | null;

// Returns the job's Australian city and state, ELSEWHERE when the text names a place outside Australia,
// or null when it doesn't say. Several locations count as Australian when any one of them is.
//   "Sydney, NSW" -> Sydney, New South Wales       "Perth, WA" / "Atwell, WA 6164" -> Western Australia
//   "Singapore OR Sydney" / "Hong Kong, Sydney" / "Australia; Santa Clara, CA" -> Australian
//   "Seattle, WA" / "Bellevue, WA" / "Melbourne, FL" / "Victoria, BC" / "Perth, Scotland" -> ELSEWHERE
//   "Adelaide, SA" -> South Australia                "Riyadh, SA" -> ELSEWHERE
//   "Remote" / "APAC" / "Clayton" / "Atwell" (company atwellgroup) -> null
export function parseLocation(text: string | null, companyName?: string): Parsed {
  if (!text) return null;
  const company = toKey(companyName ?? "").replace(/[^a-z0-9]/g, "");

  // Separate locations: "Singapore OR Sydney", "New York, NY / Bellevue, WA", "Australia; Singapore".
  const locations = text
    .split(/[/|;]|\s+or\s+/i)
    .map((location) => location.trim())
    .filter((location) => location !== "");

  let results = locations.map((location) => parseOneLocation(location, company, true));
  // "WA" or "SA" is too weak to make a job Australian next to a location that's clearly elsewhere:
  // "New York, NY / Sunnyvale, CA / Bellevue, WA".
  if (results.includes(ELSEWHERE)) {
    results = locations.map((location) => parseOneLocation(location, company, false));
  }
  const australian = results.find((result) => result !== null && result !== ELSEWHERE);
  if (australian) return australian;
  return results.includes(ELSEWHERE) ? ELSEWHERE : null;
}

// The first item that parse places in Australia.
export function firstAustralian<T>(items: T[], parse: (item: T) => Parsed): AustralianLocation | null {
  for (const item of items) {
    const place = parse(item);
    if (place !== null && place !== ELSEWHERE) return place;
  }
  return null;
}

// One place a job is listed at: its structured address ("Sydney, New South Wales, Australia") and/or its free text.
export interface LocationCandidate {
  address?: string | null;
  text?: string | null;
}

// Where a job is, from the location candidates its fetcher extracted, most reliable first: locations are the job's
// primary then secondary locations, offices are the organisation's offices the job is attached to.
//   - Each candidate's structured address decides when it names a place; its vaguer free text only counts when the
//     address doesn't say, so a foreign address isn't overridden by text like "Sydney".
//   - The first Australian location wins.
//   - Offices count only when no location names a place ("Remote", "Multiple"), and then any Australian office does.
//   - A bare suburb ("Heritage Park") loses to offices that are all outside Australia ("Irvine, California").
// Returns null when the job isn't in Australia.
export function placeJob(
  { locations, offices = [] }: { locations: LocationCandidate[]; offices?: LocationCandidate[] },
  companyName?: string,
): AustralianLocation | null {
  const placeOf = (candidate: LocationCandidate) =>
    parseLocation(candidate.address ?? null, companyName) ??
    parseLocation(candidate.text ?? null, companyName);
  const own = firstAustralian(locations, placeOf);
  const office = firstAustralian(offices, placeOf);
  if (own) {
    const overruled = own.bareSuburb && !office && offices.some((o) => placeOf(o) === ELSEWHERE);
    return overruled ? null : own;
  }
  if (locations.some((location) => placeOf(location) !== null)) return null;
  return office;
}

// "Sydney", "New South Wales", "Australia" -> "Sydney, New South Wales, Australia", skipping missing parts.
export function joinAddress(...parts: unknown[]): string | null {
  const text = parts
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .join(", ");
  return text || null;
}

// One location, its parts separated by commas, brackets, a spaced dash or ":": "Sydney, NSW", "AU: Melbourne",
// "Australia- Sydney". Work arrangements and office words around a place are dropped: "Sydney Office".
function parseOneLocation(text: string, company: string, trustAmbiguousState: boolean): Parsed {
  // Bracketed office or airport codes aren't countries: "Austin (AUS)", "Sydney, AUS (SYD-01)".
  let parts = text
    .replace(/\(\s*[A-Z]{3}(?:-\d+)?\s*\)/g, "")
    .split(/[,():]|\s+[-–]\s*|\s*[-–]\s+/)
    .map((part) =>
      part
        .trim()
        .replace(/^(remote|hybrid|on-?site|in-?office|office|hq|headquarters)\b[\s\-–]*/i, "")
        .replace(/[\s\-–]*\b(remote|hybrid|on-?site|in-?office|office|hq|headquarters)$/i, "")
        .trim(),
    )
    .filter((part) => part !== "");

  // Postcodes: Australia's have 4 digits, so a 5-digit (US) ZIP places the job elsewhere: "WA 98002".
  let hasPostcode = false;
  const withoutPostcodes: string[] = [];
  for (const part of parts) {
    const [, rest, code] = part.match(/^(.*?)\s*\b(\d{4,5})(?:-\d{4})?$/) ?? [];
    if (code === undefined) {
      withoutPostcodes.push(part);
      continue;
    }
    if (code.length === 5) return ELSEWHERE;
    hasPostcode = true;
    if (rest) withoutPostcodes.push(rest);
  }
  // "Sydney NSW" -> ["Sydney", "NSW"]
  parts = withoutPostcodes.flatMap((part) => {
    const [, rest, lastWord] = part.match(/^(.+)\s+(\S+)$/) ?? [];
    return rest && statesByName.has(toKey(lastWord!)) ? [rest, lastWord!] : [part];
  });

  // Countries, US states and Canadian provinces: "UK", "TX", "Ohio", "BC". One at the end is an address
  // that every earlier part belongs to ("Perth, Scotland", "Victoria, Victoria, Hong Kong"). Otherwise the
  // parts are a list ("Hong Kong, Sydney", "Australia, Singapore"), and a place directly followed by a
  // foreign one belongs to it ("Melbourne, Florida, United States").
  const countryOf = (part: string) => {
    // A state code before a country code: "Adelaide, SA" is South Australia unless the text says otherwise.
    if (AMBIGUOUS_STATE_CODES.has(toKey(part))) return null;
    const code = countryCodeOf(part);
    if (code) return code;
    const key = toKey(part);
    return foreignRegions.has(key) || FOREIGN_WORLD_REGIONS.has(key) ? "foreign region" : null;
  };
  const countries = parts.map(countryOf);
  const countryCount = countries.filter((code) => code !== null).length;
  const lastCountry = countries.at(-1);
  if (countryCount === 1 && lastCountry && lastCountry !== "AU") return ELSEWHERE;
  const belongsElsewhere = (i: number) => {
    const next = countries[i + 1];
    return next !== undefined && next !== null && next !== "AU";
  };

  // 1. Go through the parts, collecting what places the job in Australia.
  let state: State | undefined;
  let namesAustralia = false;
  let ambiguousState: string | undefined; // "wa" or "sa"
  let namesElsewhere = false;
  const cityKeys: string[] = [];
  parts.forEach((part, i) => {
    const key = toKey(part);
    if (countries[i] === "AU") namesAustralia = true;
    else if (countries[i]) namesElsewhere = true;
    else if (belongsElsewhere(i)) return;
    else if (AMBIGUOUS_STATE_CODES.has(key)) ambiguousState ??= key; // decided below
    else if (statesByName.has(key)) {
      state ??= statesByName.get(key);
      namesAustralia = true;
    } else if (australianCities.has(key)) cityKeys.push(key);
    else if (biggestElsewhere.has(key)) namesElsewhere = true; // "Seattle", unless also "Sydney"
    else if (australianCities.has(withoutCompass(key))) cityKeys.push(withoutCompass(key)); // "Dandenong South"
    else if (/\baustralia\b/i.test(part)) namesAustralia = true; // free text: "home-based in Southern Australia"
  });

  // 2. "WA" / "SA" is the Australian state when the text also says Australia, has a 4-digit postcode, or names a
  //    city in that state at least as big as any place of that name elsewhere ("Perth, WA", "Adelaide, SA").
  //    Otherwise it's Washington ("Bellevue, WA") or Saudi Arabia ("Riyadh, SA").
  if (ambiguousState && trustAmbiguousState && !namesElsewhere) {
    const named = statesByName.get(ambiguousState)!;
    const inState = cityKeys.some((key) => {
      const city = australianCities.get(key)!.find((c) => c.adminCode === named.adminCode);
      return city !== undefined && city.population >= (biggestElsewhere.get(key) ?? 0);
    });
    if (!namesAustralia && !hasPostcode && !inState) return ELSEWHERE;
    state ??= named;
    namesAustralia = true;
  } else if (ambiguousState) {
    namesElsewhere = true;
  }

  // 3. Pick the city: the one in the named state if there is one, otherwise the biggest.
  //    With no state or "Australia" in the text, the city must be a major one and the biggest place with that name
  //    ("Perth" stays, "Richmond" goes), or the whole location with a name found only in Australia ("Ultimo").
  let city: City | undefined;
  for (const key of cityKeys) {
    const cities = australianCities.get(key)!;
    const candidate = state
      ? cities.find((c) => c.adminCode === state!.adminCode)
      : cities[0];
    if (!candidate) continue;
    const elsewhere = biggestElsewhere.get(key);
    const major =
      candidate.population >= MAJOR_CITY_POPULATION &&
      candidate.population >= (elsewhere ?? 0);
    const onlyInAustralia = elsewhere === undefined && parts.length === 1;
    if (namesAustralia || major || onlyInAustralia) {
      city = candidate;
      break;
    }
  }

  // 4. Keep the job only if something placed it in Australia (here there isn't enough data to justify).
  if (!namesAustralia && !city) return namesElsewhere ? ELSEWHERE : null;

  const place: AustralianLocation = {
    city: /\bremote\b/i.test(text) ? REMOTE_CITY : (city?.name ?? null),
    state:
      (state ?? (city && statesByAdminCode.get(city.adminCode)))?.name ?? null,
    country: "Australia",
  };
  const major =
    city !== undefined &&
    city.population >= MAJOR_CITY_POPULATION &&
    city.population >= (biggestElsewhere.get(toKey(city.name)) ?? 0);
  if (!namesAustralia && !major) {
    // A small place that's just the company's name isn't where the job is: "Atwell" for atwellgroup.
    // Major cities are never rejected this way: "Sydney" for sydneywater.
    if (parts.length === 1 && isCompanyName(parts[0]!, company)) return null;
    place.bareSuburb = true;
  }
  return place;
}

// Suffixes boards add to a company's name in its board id: "atwellgroup", "acmecareers", "acmeau".
const COMPANY_ID_SUFFIX = /(group|careers|jobs|australia|au|inc|ltd|pty|hq)$/;

// Whether the place is the company's whole name, with or without a board-id suffix: "Atwell" for atwellgroup.
function isCompanyName(place: string, company: string): boolean {
  const key = toKey(place).replace(/[^a-z0-9]/g, "");
  return key !== "" && (company === key || company.replace(COMPANY_ID_SUFFIX, "") === key);
}

// Suburbs missing from the city data are often a known place plus a direction: "dandenong south" -> "dandenong".
function withoutCompass(key: string): string {
  return key.replace(/^(north|south|east|west)\s+|\s+(north|south|east|west)$/, "");
}

// The UK's nations aren't ISO countries, so "Perth, Scotland" would otherwise read as Perth WA.
const UK_NATIONS = new Set(["england", "scotland", "wales", "northern ireland"]);

// Country names and aliases ("UK", "USA", "Aus"), alpha-2 and alpha-3 codes, in any case.
function countryCodeOf(value: string): string | null {
  if (UK_NATIONS.has(toKey(value))) return "GB";
  return (
    countries.getAlpha2Code(value, "en") ??
    (value.length === 3 ? countries.toAlpha2(value) : undefined) ??
    (value.length === 2 && countries.isValid(value)
      ? value.toUpperCase()
      : undefined) ??
    null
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
