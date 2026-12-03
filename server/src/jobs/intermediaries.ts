// Recruitment agencies, labour hire firms and job aggregators post roles for other employers. They're kept and
// scored for users, but the visitor feed and its counts leave them out, so a visitor sees employers' own job boards.

// Words in a name that mark an agency: "Pearl Recruitment Group", "Atlas People", "Essential HR". "People" followed by
// "'s" is a possessive ("People's Choice"), not an agency.
const AGENCY_NAME = /\b(recruit\w*|staffing|personnel|labour hire|talents?|headhunt\w*|human resources|hr|people(?!['’]s))\b/i;

// Agencies and aggregators whose names don't say so, each checked against its own ads.
const KNOWN_INTERMEDIARIES = new Set([
  "advance thinking",
  "apexfocusgroup",
  "avomind",
  "careers in demand",
  "chelgrave contracting australia",
  "employee matters",
  "exact contracting",
  "guma warnii resources",
  "jobgether",
  "jobs for humanity",
  "myndshift group",
  "niche resources",
  "powerstaff consulting",
  "pragmatike",
  "purple patch consulting",
  "rsgx",
  "smart industrial",
  "the nanny connection",
  "tradeconnex",
  "young guns container crew",
]);

export function isIntermediary(name: string): boolean {
  const key = name.trim().replace(/\s+/g, " ").toLowerCase();
  return KNOWN_INTERMEDIARIES.has(key) || AGENCY_NAME.test(key);
}
