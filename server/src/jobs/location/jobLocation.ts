// Each state's code and its full name, as jobs.state holds it.
export const STATE_NAMES = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  SA: "South Australia",
  WA: "Western Australia",
  TAS: "Tasmania",
  ACT: "Australian Capital Territory",
  NT: "Northern Territory",
} as const;
const STATE_CODES: Record<string, string> = Object.fromEntries(Object.entries(STATE_NAMES).map(([code, name]) => [name, code]));

// Where a card says a job is: "Sydney NSW", "Queensland", "Remote (Australia)"
// for a remote job with no place (a remote one with a place shows its place: the card's work mode says remote), or null
// when nothing is known, so the card shows nothing at all: never "()" or a separator with nothing after it.
export function jobLocation(city: string | null, state: string | null, remote: boolean): string | null {
  const town = city?.trim() || null;
  const region = state?.trim() || null;
  const place = town && region && town !== region ? `${town} ${STATE_CODES[region] ?? region}` : (town ?? region);
  return place ?? (remote ? "Remote (Australia)" : null);
}
