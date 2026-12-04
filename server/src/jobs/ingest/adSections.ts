import { isRecord, stringOrNull } from "../boards/shared/http.js";
import { htmlToText, jobDescription } from "./jobDescription.js";

// A job's ad as matching reads it: its vital parts (what the role is, what it involves and what it requires), the
// rest of the ad (who the company is, benefits, values, how to apply) left out. Built by rules only, at ingest.
export const MIN_AD_CHARS = 300; // fewer left than this and the job counts as having no ad
export const MAX_AD_CHARS = 6_000;
// A paragraph in this many of a company's ads is the company's, not the job's.
export const REPEATED_IN_ADS = 3;

type Side = "involves" | "requires" | "boilerplate";

// Headings by what follows them, matched against the whole heading in lower case, with straight apostrophes and no
// trailing "?". Requires is tried first ("About you" isn't an "about us"), then involves, then boilerplate; a heading
// matching none of them is read as part of the section it's in. Boilerplate includes the fields some boards print
// above or below the ad (employment type, job id, pay range): they say nothing about the work.
const anyOf = (alternatives: string[]) => new RegExp(`^(${alternatives.join("|")})$`);
const HEADINGS: [Side, RegExp][] = [
  [
    "requires",
    anyOf([
      "requirements?",
      "(key |minimum |essential |desirable |preferred |mandatory |basic |the |role |required )?(qualifications?|requirements|criteria)( (&|and) experience)?",
      "(key )?selection criteria",
      "about you",
      "essential( criteria| skills| requirements)?",
      "desirable( criteria| skills)?",
      "(key |required |your |relevant |mandatory |preferred |optional )?(skills|experience|skill sets)( and| &|/)? ?(experience|qualifications|skills|competencies|required)?( required)?",
      "experience( required)?",
      "years of experience required",
      "education( qualification)?",
      "degrees/field of study (required|preferred)",
      "certifications.*",
      "(what )?you('ll| will)?( also)? (need|bring|have)( to have)?",
      "what you need( to have)?",
      "what (do|will) (i|you) need",
      "what you bring",
      "you have",
      "(who|what) you are",
      "who are you",
      "(is this|is it) you.*",
      "your (background|profile|qualifications)",
      "eligibility( criteria)?",
      "(our |the )?ideal (candidate|.* will have)",
      "(what |who )?we('re| are) looking for( someone who)?",
      "who are we looking for",
      "we('re| are) interested in hearing from people who",
      "to be considered,? you (should|must|will) (possess|have)",
      "to be successful.*",
      "the qualities.*",
      "let's talk about you",
      "nice to haves?",
      "bonus points.*",
      "(highly regarded|advantageous|preferred|required)",
      "(position|other|additional) requirements",
      "competencies",
      "profile",
      "must[- ]haves?",
      "pre-employment checks?",
      "how (can|do) i be successful.*",
      "what makes (a difference for (us|you)|you stand out)",
      "the qualifications.*",
      "what('s| is) (required|preferred)",
      "requirements include",
    ]),
  ],
  [
    "involves",
    anyOf([
      "about (the|this) (role|opportunity|position|job|team)",
      "the (role|opportunity|position|team|job)",
      "what('s| is) the (role|opportunity|job)",
      "your (new )?(role|opportunity|day|day-to-day|team|impact|part in .*)",
      "(role|position|job) (overview|summary|description|purpose|details|duties)",
      "job description( summary| & summary)?",
      "description",
      "(key |core |your |main |the )?(responsibilit(y|ies)|accountabilit(y|ies)|duties|tasks|activities)( areas| include)?",
      "roles? (and|&) responsibilities",
      ".*\\b(responsibilities|duties)( will)? (include|be to|are)",
      "(we will count on you|you will be responsible for|you will)( to)?",
      "what you('ll| will) (do|own|be doing|achieve|work on)",
      "what will you be doing",
      "what this (role|opportunity|position) involves",
      "what you will do and achieve",
      "(on )?a typical day,? you('ll| will)",
      "what success looks like.*",
      "why this role.*",
      "in this role.*",
      "how you('ll| will) make (a difference|an impact)",
      "how will you make an impact",
      "a day in the life.*",
      "day[- ]to[- ]day",
      "(our |the )?tech(nology)? stack",
      "meet the team",
      "your role will include",
      ".* you will",
    ]),
  ],
  [
    "boilerplate",
    anyOf([
      "about (us|[\\w&.' -]{0,40})",
      "who (we are|are we|is .*)",
      "the company",
      "company( name)?",
      "our (story|company|culture|values|mission|vision|purpose|people|benefits.*|perks.*|offer|value proposition|commitment.*)",
      "(company|organisation|organization) (overview|description|profile)",
      "culture",
      "values",
      "why .*",
      "(the |employee )?benefits.*",
      "perks.*",
      "rewards?.*",
      "remuneration.*",
      "salary( (and|&) benefits| packaging.*)?",
      "pay range",
      "hourly rates.*",
      "(what|why) we (can )?offer.*",
      "we offer",
      "what('s| is) (on offer|in it for you|next)",
      "what you('ll| will| can) (get|receive|enjoy|gain|expect from us)",
      "in return,? we('ll| will) (give|offer) you",
      "in joining our team,? you can access",
      "how to apply",
      "apply( now)?",
      "to apply",
      "next steps",
      "what to expect when you apply",
      "interested",
      "ready (to|for) .*",
      "care to join .*",
      "join us.*",
      "see yourself in our team",
      "we encourage you to apply",
      "equal (employment )?opportunit.*",
      "diversity.*",
      "inclusion.*",
      "eeo.*",
      "accommodations",
      "come as you are",
      "everyone matters",
      "know you belong",
      "bring all of you.*",
      "life at .*",
      "working (at|for|with) .*",
      "additional information.*",
      "other information",
      "important notice.*",
      "(data )?privacy.*",
      "view .*",
      "reconciliation.*",
      "code of conduct.*",
      "child safe.*",
      "(commitment to )?safeguarding.*",
      "safe workplace",
      "closing date.*",
      "applications? close.*",
      "interview process",
      "(our|the) (recruitment|hiring|application) process.*",
      "our process.*",
      "working hours",
      "location(s|\\(s\\))?",
      "(primary|additional) locations?",
      "language",
      "what drives us",
      "freedom to grow.*",
      "unleash your potential",
      "(job|requisition) (id|tags|category|schedule|posting end date)",
      "date posted",
      "original posting",
      "number of positions available",
      "(employment|contract|remote|time|worker|work) type.*",
      "(work|shift) (schedule|details.*)",
      "management level",
      "line of service",
      "industry/sector",
      "specialism",
      "department",
      "travel requirements",
      "available for work visa sponsorship",
      "government clearance required",
      "linkedin|twitter|instagram|facebook",
    ]),
  ],
];

// Sentences that are boilerplate wherever they appear, heading or not, and lines of LinkedIn's posting tags.
const BOILERPLATE_LINE =
  /\b(equal opportunity employer|we (welcome|encourage) applications from|aboriginal and(\/or)? torres strait islander (people|peoples|applicants)|reasonable adjustments?|regardless of (race|age|gender)|without regard to|privacy (policy|statement)|#LI-[A-Z0-9]+|no agencies|applications? (close|closing)|salary packag\w*|(click|press|hit) (on )?["“]?apply|apply now|to apply,? (please|simply|click|submit|send)|submit your (application|resume|cv))\b|^(#?li[-_][a-z0-9]+[\s#]*)+$/i;

// The heading's side when the line is a heading, or null.
export function headingSide(line: string): Side | null {
  const text = line
    .trim()
    .replace(/[:：]\s*$/, "")
    .replace(/^[#*\s]+|[*\s]+$/g, "");
  if (text.length === 0 || text.length > 70 || /^[-•*\d]/.test(line.trim())) return null;
  if (/[.!]$/.test(text) && !/:\s*$/.test(line)) return null; // a sentence, not a heading
  const key = text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .replace(/\s*\?$/, "");
  for (const [side, pattern] of HEADINGS) if (pattern.test(key)) return side;
  return null;
}

interface Line {
  text: string;
  side: Side | "opening"; // the section it's in: "opening" before the ad's first heading
  heading: boolean;
  dropped: boolean; // a boilerplate sentence wherever it is
}

// The ad's lines, each with the section it's in. Lever keeps what the job involves and requires in its own lists, each
// a section of its own under its heading: one whose heading says nothing is the job's.
function adLines(raw: unknown): Line[] {
  const lines: Line[] = [];
  const add = (text: string, start: Side | "opening", section = start) => {
    let side = section;
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const heading = headingSide(trimmed);
      side = heading ?? side;
      lines.push({ text: trimmed, side, heading: heading !== null, dropped: BOILERPLATE_LINE.test(trimmed) });
    }
  };
  if (isRecord(raw) && Array.isArray(raw.lists)) {
    add(stringOrNull(raw.descriptionPlain) ?? htmlToText(stringOrNull(raw.description) ?? ""), "opening");
    for (const list of raw.lists.filter(isRecord)) {
      const heading = stringOrNull(list.text) ?? "";
      const side = headingSide(heading) ?? "involves";
      const content = stringOrNull(list.content);
      add([heading, content ? htmlToText(content) : ""].filter(Boolean).join("\n"), side, side);
    }
    add(stringOrNull(raw.additionalPlain) ?? "", "opening");
    return lines;
  }
  add(jobDescription(raw, Infinity), "opening");
  return lines;
}

// A paragraph as it's compared across a company's ads: its words, in lower case.
export function paragraphKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// The paragraphs (not headings) found in at least REPEATED_IN_ADS of these ads, one company's, by paragraphKey. An ad
// listed more than once (the same text for several places) counts once.
export function repeatedParagraphs(raws: unknown[]): Set<string> {
  const counts = new Map<string, number>();
  const seenAds = new Set<string>();
  for (const raw of raws) {
    const lines = adLines(raw).filter((line) => !line.heading);
    const ad = lines.map((line) => line.text).join("\n");
    if (seenAds.has(ad)) continue;
    seenAds.add(ad);
    for (const key of new Set(lines.map((line) => paragraphKey(line.text)).filter(Boolean))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].flatMap(([key, count]) => (count >= REPEATED_IN_ADS ? [key] : [])));
}

const VITAL = new Set<Line["side"]>(["involves", "requires"]);

// The ad's vital parts, at most MAX_AD_CHARS: its sections about the role, what it involves and what it requires,
// without boilerplate sentences or paragraphs its company repeats in other ads (repeated, from repeatedParagraphs).
// Under MIN_AD_CHARS of those (an ad whose sections aren't headed, or whose headings aren't recognised), it's the
// whole ad without its boilerplate sections and sentences, and without its repeated paragraphs too if that still
// leaves MIN_AD_CHARS: in a company's templated ads they're the job's own duties and requirements. Null when even the
// ad without boilerplate is under MIN_AD_CHARS: the job has no ad to match on.
export function cleanAd(raw: unknown, repeated: ReadonlySet<string> = new Set()): string | null {
  const lines = adLines(raw);
  const isRepeated = (line: Line) => !line.heading && repeated.has(paragraphKey(line.text));
  const isBoilerplate = (line: Line) => line.side === "boilerplate" || line.dropped;

  const vital = withoutBareHeadings(lines.filter((line) => VITAL.has(line.side) && !line.dropped && !isRepeated(line)));
  if (length(vital) >= MIN_AD_CHARS) return capped(vital);

  const content = withoutBareHeadings(lines.filter((line) => !isBoilerplate(line)));
  const unrepeated = withoutBareHeadings(content.filter((line) => !isRepeated(line)));
  const kept = length(unrepeated) >= MIN_AD_CHARS ? unrepeated : content;
  return length(kept) >= MIN_AD_CHARS ? capped(kept) : null;
}

// Without headings that are left with nothing under them before the next heading.
function withoutBareHeadings(lines: Line[]): Line[] {
  return lines.filter((line, i) => !line.heading || (i + 1 < lines.length && !lines[i + 1]!.heading));
}

function length(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + line.text.length + 1, 0) - (lines.length > 0 ? 1 : 0);
}

// The lines joined, cut at the last whole line within MAX_AD_CHARS (or at a word, when the first line is longer).
function capped(lines: Line[]): string {
  const text = lines.map((line) => line.text).join("\n");
  if (text.length <= MAX_AD_CHARS) return text;
  const part = text.slice(0, MAX_AD_CHARS - 1);
  const cut = part.lastIndexOf("\n");
  if (cut > MAX_AD_CHARS / 2) return `${part.slice(0, cut)}\n…`;
  const space = part.lastIndexOf(" ");
  return `${space > MAX_AD_CHARS / 2 ? part.slice(0, space) : part}…`;
}
