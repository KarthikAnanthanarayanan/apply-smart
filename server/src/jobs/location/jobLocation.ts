const STATE_CODES: Record<string, string> = {
  "New South Wales": "NSW",
  Victoria: "VIC",
  Queensland: "QLD",
  "Western Australia": "WA",
  "South Australia": "SA",
  Tasmania: "TAS",
  "Australian Capital Territory": "ACT",
  "Northern Territory": "NT",
};

// Where a card says a job is: "Sydney NSW", "Sydney NSW +3" when it's in more places, "Queensland", "Remote (Australia)"
// for a remote job with no place (a remote one with a place shows its place: the card's work mode says remote), or null
// when nothing is known, so the card shows nothing at all: never "()" or a separator with nothing after it.
export function jobLocation(city: string | null, state: string | null, remote: boolean, morePlaces = 0): string | null {
  const town = city?.trim() || null;
  const region = state?.trim() || null;
  const place = town && region && town !== region ? `${town} ${STATE_CODES[region] ?? region}` : (town ?? region);
  if (!place) return remote ? "Remote (Australia)" : null;
  return morePlaces > 0 ? `${place} +${morePlaces}` : place;
}
