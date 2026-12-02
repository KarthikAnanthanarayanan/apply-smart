// Where a card says a job is: "Sydney, New South Wales", "Sydney, New South Wales · remote", "Remote", or null when
// nothing is known, so the card shows nothing at all: never "()" or a separator with nothing after it.
export function jobLocation(city: string | null, state: string | null, remote: boolean): string | null {
  const parts = [...new Set([city, state].map((part) => part?.trim()).filter((part): part is string => !!part))];
  const place = parts.join(", ");
  if (remote) return place ? `${place} · remote` : "Remote";
  return place || null;
}
