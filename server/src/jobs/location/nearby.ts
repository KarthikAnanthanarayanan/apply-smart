import { createRequire } from "node:module";

// Which places are within commuting distance of where someone lives, so scoring can tell a job near them from one in
// the next city or state. Places come from the same list the job normaliser names cities with (all-the-cities), so a
// job's stored city and state ("Parramatta", "New South Wales") compare directly with what this gives.

// About an hour's commute.
export const COMMUTE_KM = 60;

const STATE_NAMES: Record<string, string> = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  WA: "Western Australia",
  SA: "South Australia",
  TAS: "Tasmania",
  ACT: "Australian Capital Territory",
  NT: "Northern Territory",
};

interface Town {
  name: string;
  state: string; // full name
  latitude: number;
  longitude: number;
  population: number;
}

const require = createRequire(import.meta.url);
const stateOfAdminCode = new Map<string, string>();
for (const row of require("iso3166-2-db/regions/AU/en.json") as { name: string; admin: string }[])
  stateOfAdminCode.set(row.admin, row.name);

const towns: Town[] = [];
for (const row of require("all-the-cities") as {
  name: string;
  country: string;
  adminCode: string;
  population: number;
  loc: { coordinates: [number, number] };
}[]) {
  const state = stateOfAdminCode.get(row.adminCode);
  if (row.country !== "AU" || !state) continue;
  const [longitude, latitude] = row.loc.coordinates;
  towns.push({ name: row.name, state, latitude, longitude, population: row.population });
}

const key = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();

const TOWN_NAMES = new Set(towns.map((town) => key(town.name)));

// Whether text (any case) is the name of an Australian city or town.
export function isTownName(text: string): boolean {
  return TOWN_NAMES.has(key(text));
}

// Kilometres between two points on the earth's surface.
function kilometresBetween(a: Town, b: Town): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export interface Home {
  state: string | null; // full name, as jobs store it
  places: string[]; // "city|state" of every place within COMMUTE_KM, theirs included
  remoteOnly: boolean;
}

// Where someone lives (a city or town and a state code, as the resume parse gives them), as scoring compares it with
// jobs: their state, and every place within COMMUTE_KM, in any state ("Albury" takes in Wodonga). A town not in the
// list is near only itself. null when they gave neither a city nor a state.
export function homeOf(location: { city: string | null; state: string | null; remote_only: boolean } | undefined): Home | null {
  if (!location) return null;
  const state = location.state ? (STATE_NAMES[location.state] ?? null) : null;
  if (!location.city && !state) return location.remote_only ? { state: null, places: [], remoteOnly: true } : null;
  const places = new Set<string>();
  if (location.city) {
    const wanted = key(location.city);
    const matches = towns.filter((town) => key(town.name) === wanted && (!state || town.state === state));
    const home = matches.sort((a, b) => b.population - a.population)[0];
    if (home) {
      for (const town of towns) if (kilometresBetween(home, town) <= COMMUTE_KM) places.add(`${town.name}|${town.state}`);
    } else if (state) places.add(`${location.city}|${state}`);
  }
  return { state, places: [...places].sort(), remoteOnly: location.remote_only };
}
