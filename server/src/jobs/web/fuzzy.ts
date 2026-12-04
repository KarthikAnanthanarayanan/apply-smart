// How a list's role is matched to an employer's ad: its title, its employer's name and its place.

// A title at or above this is the same role. Below it, the best candidate is logged with its score and not used.
export const TITLE_MATCH = 0.75;
// An employer name at or above this is the same employer.
export const NAME_MATCH = 0.85;

const TITLE_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "of",
  "for",
  "in",
  "at",
  "to",
  "with",
  "on",
  "or",
  "role",
  "position",
  "opportunity",
]);
const LEGAL_WORDS = new Set([
  "pty",
  "ltd",
  "limited",
  "inc",
  "incorporated",
  "llc",
  "plc",
  "corp",
  "corporation",
  "co",
  "company",
  "holdings",
  "group",
  "se",
  "ag",
  "nv",
  "gmbh",
  "pte",
  "llp",
  "bv",
  "australia",
  "australian",
  "aus",
  "au",
  "the",
  "and",
]);
const ABBREVIATIONS: Record<string, string> = {
  sr: "senior",
  jr: "junior",
  grad: "graduate",
  grads: "graduate",
  graduates: "graduate",
  interns: "intern",
  internship: "intern",
  internships: "intern",
  eng: "engineer",
  engineering: "engineer",
  engineers: "engineer",
  dev: "developer",
  mgr: "manager",
  asst: "assistant",
  admin: "administration",
  administrator: "administration",
};

export function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9+#]+/)
    .filter(Boolean)
    .map((word) => ABBREVIATIONS[word] ?? word);
}

function titleWords(title: string): Set<string> {
  return new Set(words(title).filter((word) => !TITLE_STOPWORDS.has(word)));
}

// 0..1: the share of words the two titles have in common (Dice), lifted by character trigrams for spelling and word
// order differences. Years must agree: a 2026 and a 2027 graduate program are different roles.
export function titleSimilarity(a: string, b: string): number {
  const wa = titleWords(a);
  const wb = titleWords(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  const yearsA = [...wa].filter((w) => /^20\d\d$/.test(w));
  const yearsB = [...wb].filter((w) => /^20\d\d$/.test(w));
  if (yearsA.length > 0 && yearsB.length > 0 && !yearsA.some((y) => yearsB.includes(y))) return 0;
  const shared = [...wa].filter((w) => wb.has(w)).length;
  const dice = (2 * shared) / (wa.size + wb.size);
  const score = Math.max(dice, 0.9 * trigramSimilarity([...wa].sort().join(" "), [...wb].sort().join(" ")));
  // A title that only adds words ("Analyst" -> "Integration Analyst") can be the same role. Two that each name
  // something the other doesn't ("... - Balcatta" and "... - Malaga", "AI Gateway" and "AI Adoption") are two roles
  // unless they agree closely: DIVERGENT_MATCH scores only reach TITLE_MATCH.
  return diverge(wa, wb) ? score * (TITLE_MATCH / DIVERGENT_MATCH) : score;
}

const DIVERGENT_MATCH = 0.85;

// Whether each title has a word the other has nothing like (a spelling variant, "organisation"/"organization", is alike).
function diverge(wa: Set<string>, wb: Set<string>): boolean {
  const onlyA = [...wa].filter((w) => !wb.has(w));
  const onlyB = [...wb].filter((w) => !wa.has(w));
  const alike = (w: string, others: string[]) => others.some((o) => trigramSimilarity(w, o) >= 0.6);
  return onlyA.some((w) => !alike(w, onlyB)) && onlyB.some((w) => !alike(w, onlyA));
}

function trigrams(text: string): Map<string, number> {
  const padded = `  ${text} `;
  const grams = new Map<string, number>();
  for (let i = 0; i + 3 <= padded.length; i++) {
    const gram = padded.slice(i, i + 3);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
}

function trigramSimilarity(a: string, b: string): number {
  const ga = trigrams(a);
  const gb = trigrams(b);
  let shared = 0;
  for (const [gram, count] of ga) shared += Math.min(count, gb.get(gram) ?? 0);
  const total = [...ga.values()].reduce((s, n) => s + n, 0) + [...gb.values()].reduce((s, n) => s + n, 0);
  return total === 0 ? 0 : (2 * shared) / total;
}

// An employer's name without its legal form or country: "ALDI STORES LIMITED" -> "aldi stores".
export function employerKey(name: string): string {
  return words(name)
    .filter((word) => !LEGAL_WORDS.has(word))
    .join(" ");
}

export function nameSimilarity(a: string, b: string): number {
  const ka = employerKey(a);
  const kb = employerKey(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  // "Westpac" and "Westpac Banking": one name is the other's leading words.
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  if (long.startsWith(`${short} `) && short.length >= 4) return 0.9;
  return trigramSimilarity(ka, kb);
}

// The names an employer goes by in one listing: "OPSM (EssilorLuxottica Group)" -> OPSM, EssilorLuxottica Group;
// "Tencent/Lightspeed Studios" -> Tencent, Lightspeed Studios. The whole name comes first.
export function nameVariants(name: string): string[] {
  const variants = [name];
  const outside = name
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  variants.push(outside, ...[...name.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]!.trim()));
  if (outside.includes("/")) variants.push(...outside.split("/").map((part) => part.trim()));
  const seen = new Set<string>();
  return variants.filter((variant, i) => {
    // "(via Hays)" or "(Recruitment)" names an agency, not the employer.
    if (i > 0 && /\b(via|recruit\w*|agency|contract\w*|behalf|hiring|staffing|temp)\b/i.test(variant)) return false;
    const key = employerKey(variant);
    if (key.length < 2 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Whether a name is the employer's, by any name the listing gives it.
export function isEmployer(name: string, listed: string): boolean {
  return nameVariants(listed).some((variant) => nameSimilarity(name, variant) >= NAME_MATCH);
}

// Slugs an employer's board or site might use: "Kraft Heinz" -> kraftheinz, kraft-heinz, kraft_heinz, kraft.
export function nameSlugs(name: string): string[] {
  const key = employerKey(name).split(" ").filter(Boolean);
  if (key.length === 0) return [];
  const slugs = [key.join(""), key.join("-"), key.join("_"), key[0]!];
  if (key.length > 1) slugs.push(key.map((w) => w[0]).join("")); // initials: "Australian Securities Exchange" -> ase
  return [...new Set(slugs.filter((slug) => slug.length >= 2))];
}

export interface Place {
  city: string | null;
  state: string | null;
}

// Whether an ad's place fits the place the list gave. Lists name a suburb ("Barangaroo") where the ad names the city,
// or one of several places ("Sydney +1"), so only two different states count as different places.
export function placesAgree(listed: Place, ad: Place): boolean {
  if (listed.city && ad.city && listed.city.toLowerCase() === ad.city.toLowerCase()) return true;
  return !listed.state || !ad.state || listed.state === ad.state;
}
