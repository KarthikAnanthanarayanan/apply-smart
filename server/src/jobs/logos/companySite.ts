// Which website is a company's own, by rules: a domain its ads link to whose name is the company's ("westpac.com.au" for
// Westpac), else its name as a domain ("estiahealth.com.au"), taken only when that site's home page names the company.
// A link to the job board, a social network or a parent company doesn't name the company, so it's never taken.

// Second-level names under a country's domain: "westpac.com.au" is Westpac's, not "com.au"'s.
const SECOND_LEVEL = new Set(["com", "net", "org", "edu", "gov", "co", "ac", "asn", "id", "govt", "or", "ne", "go"]);

// Words a company's name may carry that its domain usually doesn't.
const LEGAL_WORDS = new Set([
  "pty",
  "ltd",
  "limited",
  "inc",
  "incorporated",
  "llc",
  "plc",
  "gmbh",
  "ag",
  "sa",
  "se",
  "nv",
  "bv",
  "corp",
  "corporation",
  "company",
  "co",
  "holdings",
  "group",
]);
// Words an acronym leaves out: "uq" for The University of Queensland.
const LINK_WORDS = new Set(["of", "and", "for", "the", "in", "at", "de"]);
const TRAILING_WORDS = new Set([...LEGAL_WORDS, "australia", "au", "anz", "apac"]);
const DOMAIN_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|ai|co|app|dev|tech|au)$/;

// The part of a host its owner registered: "careers.hitachi.com" is "hitachi.com", "www.westpac.com.au" "westpac.com.au".
export function registrableDomain(host: string): string | null {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  if (labels.length < 2 || labels.some((label) => !/^[a-z0-9-]+$/.test(label))) return null;
  const country = labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!);
  const keep = country ? 3 : 2;
  return labels.length < keep ? null : labels.slice(-keep).join(".");
}

function words(name: string): string[] {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\([^)]*\)/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export interface CompanyNames {
  full: string; // every word run together: "shellenergy"
  short: string; // without legal words, a leading "the" or a trailing "australia": "nielsen" for The Nielsen Company
  acronym: string; // first letters of the short name's words but "of", "and"...: "ey" for Ernst & Young, "" for one word
  board: string | null; // the company's own name on its job board: "estiahealth" in "estiahealth.wd105/Estia_Health_Careers"
}

export function companyNames(name: string, boardId: string): CompanyNames {
  const all = words(name);
  let short = all.filter((word) => !LEGAL_WORDS.has(word));
  if (short[0] === "the" && short.length > 1) short = short.slice(1);
  while (short.length > 1 && TRAILING_WORDS.has(short.at(-1)!)) short = short.slice(0, -1);
  if (short.length === 0) short = all;
  const board = boardId
    .toLowerCase()
    .split(/[./_]/)
    .find((part) => /^[a-z][a-z0-9-]{2,}$/.test(part) && !/^wd\d+$/.test(part));
  return {
    full: all.join(""),
    short: short.join(""),
    acronym:
      short.length > 1
        ? short
            .filter((word) => !LINK_WORDS.has(word))
            .map((word) => word[0])
            .join("")
        : "",
    board: board?.replace(/-/g, "") ?? null,
  };
}

// How well a domain's name matches the company's: 3 the same, 2 one starts with the other, 1 its acronym, 0 not at all.
export function nameMatch(domain: string, names: CompanyNames): number {
  const label = domain.split(".")[0]!.replace(/-/g, "");
  if (label === names.short || label === names.full || label === names.board) return 3;
  if (label.length >= 4 && names.short.length >= 4 && (names.short.startsWith(label) || label.startsWith(names.short))) return 2;
  if (names.acronym.length >= 2 && label === names.acronym) return 1;
  return 0;
}

// The company's domain among the hosts its ads link to: the best match by name, and of those the shortest.
export function domainFromAds(hosts: string[], names: CompanyNames): string | null {
  const domains = [...new Set(hosts.map(registrableDomain).filter((domain) => domain !== null))];
  const ranked = domains
    .map((domain) => ({ domain, match: nameMatch(domain, names) }))
    .filter(({ match }) => match > 0)
    .sort((a, b) => b.match - a.match || a.domain.length - b.domain.length || a.domain.localeCompare(b.domain));
  return ranked[0]?.domain ?? null;
}

// Guessing a domain from a short name finds other companies' sites ("icon.com.au" for ICON), so a name shorter than
// MIN_GUESSED_NAME is never guessed, and when the site the company's ads link to answered but had no usable icon, only a
// name of DISTINCT_NAME letters or more is (Airbnb's airbnb.com sends Australians to airbnb.com.au by a form).
const MIN_GUESSED_NAME = 4;
const DISTINCT_NAME = 6;

// Domains worth trying, best first: the name itself when it is one ("Visit.org"), then the company's name as
// Australian and global domains ("estiahealth.com.au").
export function guessedDomains(name: string, names: CompanyNames, adsSiteAnswered = false): string[] {
  const asDomain = name.trim().toLowerCase();
  const guesses = DOMAIN_NAME.test(asDomain) && !adsSiteAnswered ? [asDomain] : [];
  const min = adsSiteAnswered ? DISTINCT_NAME : MIN_GUESSED_NAME;
  for (const word of [names.short, names.full]) {
    if (word.length >= min) guesses.push(`${word}.com.au`, `${word}.com`);
  }
  return [...new Set(guesses)];
}

// Whether a guessed site's home page is the company's: a part of its title or site name (split at "|", "-", ":"...)
// starts with the company's name as whole words ("Estia Health" in "Aged Care | Estia Health", not "BA ICON" for ICON),
// and the page isn't a parked domain's ("estiahealth.com.au is for sale").
export function pageNamesCompany(pageNames: string[], domain: string, names: CompanyNames): boolean {
  const parked = pageNames.some((text) =>
    words(text)
      .join("")
      .includes(domain.replace(/[^a-z0-9]/g, "")),
  );
  if (parked || names.short.length < 3) return false;
  return pageNames.some((text) =>
    text.split(/\s[|\-\u2013\u2014:\u00b7\u2022]\s|[|\u2013\u2014\u00b7\u2022]/).some((part) => {
      let joined = "";
      for (const word of words(part)) {
        joined += word;
        if (joined === names.short || joined === names.full) return true;
        if (!names.short.startsWith(joined) && !names.full.startsWith(joined)) return false;
      }
      return false;
    }),
  );
}
