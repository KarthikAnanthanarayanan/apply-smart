import { readJobFacts } from "./ingest/jobFacts.js";
import { payLabel } from "./ingest/pay.js";
import { jobLocation } from "./location/jobLocation.js";

// What a job card shows besides its title, employer and tags: where it is, what it pays and its employer's logo, from a
// listed job's row as the feed and the match lists return it.
export function cardDetails(row: {
  city: string | null;
  state: string | null;
  work_mode: string | null;
  pay: unknown; // raw_data.facts.pay
  logo: string | null; // the logo's path in the logos bucket, or a board's own logo's https URL
}): { location: string | null; pay: string | null; logoUrl: string | null } {
  return {
    location: jobLocation(row.city, row.state, row.work_mode === "remote"),
    pay: payLabel(readJobFacts({ pay: row.pay }).pay),
    // A board's logo as it is, else the logo's address in the public logos bucket.
    logoUrl: row.logo?.startsWith("https://")
      ? row.logo
      : row.logo
        ? `${process.env.SUPABASE_URL?.replace(/\/+$/, "")}/storage/v1/object/public/logos/${encodeURI(row.logo)}`
        : null,
  };
}
