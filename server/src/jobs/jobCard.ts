import { readJobFacts } from "./ingest/jobFacts.js";
import { payLabel } from "./ingest/pay.js";
import { jobLocation } from "./location/jobLocation.js";

// A listed job's row, as the feed and the match lists return it.
export interface CardRow {
  city: string | null;
  state: string | null;
  more_places: number;
  work_mode: string | null;
  pay: unknown; // raw_data.facts.pay
  logo: string | null; // the logo's path in the logos bucket
}

// What a job card shows besides its title, employer and tags: where it is, what it pays and its employer's logo.
export function cardDetails(row: CardRow): { location: string | null; pay: string | null; logoUrl: string | null } {
  return {
    location: jobLocation(row.city, row.state, row.work_mode === "remote", row.more_places),
    pay: payLabel(readJobFacts({ pay: row.pay }).pay),
    logoUrl: row.logo ? logoUrl(row.logo) : null,
  };
}

// A logo's address in the public logos bucket.
export function logoUrl(path: string): string {
  return `${process.env.SUPABASE_URL?.replace(/\/+$/, "")}/storage/v1/object/public/logos/${encodeURI(path)}`;
}
