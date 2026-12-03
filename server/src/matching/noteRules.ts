// Words a note must never use, in every form: the prompt lists them, and a note Gemini still writes them in is rewritten.
const BANNED_WORDS: { word: string; forms: string[]; pattern: RegExp }[] = [
  { word: "align", forms: ["aligns", "aligned", "aligning", "alignment"], pattern: /\balign(s|ed|ing|ment|ments)?\b/i },
  { word: "leverage", forms: ["leverages", "leveraged", "leveraging"], pattern: /\bleverag(e|es|ed|ing)\b/i },
  { word: "robust", forms: ["robustly", "robustness"], pattern: /\brobust(ly|ness)?\b/i },
  { word: "passionate", forms: ["passion", "passions", "passionately"], pattern: /\bpassion(s|ate|ately)?\b/i },
  { word: "dynamic", forms: ["dynamics", "dynamically"], pattern: /\bdynamic(s|ally)?\b/i },
  { word: "synergy", forms: ["synergies", "synergistic"], pattern: /\bsynerg(y|ies|istic)\b/i },
  { word: "proven track record", forms: ["track record"], pattern: /\btrack records?\b/i },
  { word: "excellent opportunity", forms: ["excellent opportunities"], pattern: /\bexcellent opportunit(y|ies)\b/i },
  { word: "well-suited", forms: ["well suited", "ideally suited"], pattern: /\b(well|ideally)[ -]suited\b/i },
  { word: "perfect fit", forms: ["perfect match", "perfectly suited", "perfect for"], pattern: /\bperfect(ly)? (fit|match|suited|for)\b/i },
  { word: "great match", forms: ["great fit", "a great match"], pattern: /\bgreat (fit|match)\b/i },
];

// A check that asks them something or tells them what to do, instead of stating a fact about the job and their resume.
const QUESTION_OR_ADVICE = [
  /\?\s*$/,
  /^(please )?(check|confirm|make sure|ensure|consider|research|tailor|highlight|emphasi[sz]e|showcase|mention|prepare|ask|find out|look into|verify|double-check|reach out|follow up|be (ready|prepared|sure))\b/i,
  /\b(check|confirm|verify|ask|find out) (if|whether|that|what|how)\b/i,
  /\b(you should|you'll want to|you will want to|be sure to|be ready to|be prepared to|make sure)\b/i,
  /\bcover letter\b/i,
  /\bresearch (the|their) (company|product|business|team|organisation|organization)\b/i,
  /\bin your (application|interview)\b/i,
];

// Topics a note never raises: where they or the job are, getting there, rosters, and work rights. Police checks,
// working with children checks and NDIS worker screening aren't among them.
const NEVER_MENTIONED =
  /\b(relocat\w*|commut\w*|(be |are |is |being )?based (in|at|out of)|(live|lives|living|located) (in|near)|move to|moving to|travel(s|led|ling|ing)?|FIFO|DIDO|fly[- ]in|drive[- ]in|swing|rosters?|rostered|citizens?(hip)?|permanent resid\w*|visas?|work(ing)? rights|right to work|sponsor(ed|ship)?|security clearance|baseline clearance|NV[12]|TSPV)\b/i;

// A label Gemini sometimes puts on a note: "Eligibility: ..." or "... (eligibility)".
const LEADING_LABEL = /^\s*(eligibility|requirements?|licen[cs]es?|experience|skills?|gaps?|notes?|checks?|matches?)\s*[:–—|-]\s+/i;
const TRAILING_LABEL = /\s*[([](eligibility|requirements?|licen[cs]es?|experience|skills?|gaps?|notes?|checks?|matches?)[)\]]\s*$/i;

export function withoutLabel(note: string): string {
  const text = note.replace(LEADING_LABEL, "").replace(TRAILING_LABEL, "").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Words a sentence never opens with: a relative pronoun or conjunction means it's the tail of another sentence.
const FRAGMENT_START = /^\W*(which|who|whom|whose|and|but|or|nor|plus|including|especially|such as)\b/i;
// A sentence opening with one of these needs a main clause after its comma ("While you have X, they want Y").
const SUBORDINATE_START = /^\W*(while|although|though|whereas|because|since|if|unless|as)\b/i;
// A sentence that ends on one of these, or on ", and while ..." with nothing after, was cut off.
const DANGLING_END = /\b(and|or|but|nor|while|although|though|whereas|because|unless|the|an?|your|their|than|including|such as|plus)\W*$/i;
const UNFINISHED_CLAUSE = /,\s+(and|but|so|yet)\s+(while|although|though|whereas|because|since|if|unless|as|when)\b[^,;]*$/i;
const MIN_SENTENCE_WORDS = 4;

// Whether a note reads as one or more complete sentences: not the tail of another sentence, and not cut off.
export function isCompleteSentence(note: string): boolean {
  const text = note.trim();
  if (text.split(/\s+/).length < MIN_SENTENCE_WORDS) return false;
  if (!/^\W*[A-Z0-9]/.test(text) || FRAGMENT_START.test(text)) return false;
  if (SUBORDINATE_START.test(text) && !/,\s+\S+\s+\S+\s+\S+/.test(text)) return false;
  if (/[,;:(–—-]\s*$/.test(text) || DANGLING_END.test(text) || UNFINISHED_CLAUSE.test(text)) return false;
  const count = (pattern: RegExp) => (text.match(pattern) ?? []).length;
  return count(/\(/g) === count(/\)/g) && count(/"/g) % 2 === 0;
}

// Why a note can't be shown as written, or null when it can.
export function noteProblem(note: string): string | null {
  if (!isCompleteSentence(note)) return "isn't a complete sentence: it starts mid-sentence or is cut off";
  return ruleProblem(note);
}

// The rule a piece of a note breaks with its words or topic, or null: whether it's a whole sentence isn't checked.
function ruleProblem(note: string): string | null {
  const banned = BANNED_WORDS.find(({ pattern }) => pattern.test(note));
  if (banned) return `uses "${note.match(banned.pattern)![0]}", a banned word`;
  const topic = note.match(NEVER_MENTIONED);
  if (topic) return `mentions "${topic[0]}", a topic notes never raise (location, travel, rosters, work rights or security clearance)`;
  if (QUESTION_OR_ADVICE.some((pattern) => pattern.test(note)))
    return "asks them something or gives advice instead of stating a fact about the job and their resume";
  return null;
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const yearsIn = (text: string) => (NUMBER_WORDS.includes(text.toLowerCase()) ? NUMBER_WORDS.indexOf(text.toLowerCase()) : Number(text));
// "... which you have", "... and you already hold this": the check ends by saying they meet it.
const SAYS_THEY_MEET = /\b(which|and|as) you (already |do )?(have|hold|meet|satisfy)( (this|these|that|it|them|both))?\W*$/i;
const ASKED_YEARS = /\b(\d+)\s*\+?\s*(?:(?:-|–|to)\s*\d+\s*)?(years?|yrs|months?)\b/i;
const THEIR_YEARS =
  /\b(?:you have|you've got|you bring|your (?:resume|details) shows?|your)\s+(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten)\+?\s+(years?|yrs|months?)\b/i;
const MEETS_REQUIREMENT = /\b(?:exceeds?|meets?|satisfies|fulfils?|fulfills?)\s+(?:this|the|that|their|these|its)\s+requirements?\b/i;
const NEGATED = /(?:\bnot|\bnever|n't|\b(?:if|whether) you)\s*$/i;
const REQUIRED_YEARS =
  /\b(?:require[sd]?|requirement|ask(?:s|ed)? for|need[sd]?|must have|minimum|at least)\b[^.]*?\b\d+\s*\+?\s*(?:(?:-|–|to)\s*\d+\s*)?(?:years?|yrs|months?)\b/i;
const DESIRABLE = /\b(?:prefer(?:red|s)?|desirable|ideally|nice to have|bonus|advantage)\b/i;
// A count in years, from "12 months" or "one year".
const inYears = (count: number, unit: string) => (/^months?$/i.test(unit) ? count / 12 : count);

// "... penultimate or final year of study": a year-of-study requirement, which a student in that year meets.
const STUDY_YEAR = /\b(penultimate|final|second[- ]last)[- ]years?\b|\bfinal two years\b/i;
// Years that measure a course, not experience: "a 3-4 year degree", "the final 2 years of study".
const COURSE_YEARS =
  /\b\d+\s*(?:(?:-|–|to)\s*\d+\s*)?[- ]?years?\s+(?:of\s+)?(?:(?:a|an|the|your|their)\s+)?(?:full[- ]time\s+)?(?:bachelor\w*|degrees?|courses?|study|studies)\b/i;

export const MET_REQUIREMENT =
  "names a requirement their resume shows they meet, which isn't a gap: use a \"desirable\" item from the ad their resume doesn't show, or the most demanding stated requirement they only partly show";

// Why a check can't be shown as written, or null when it can: a note's problems, or a requirement they already meet
// (as Gemini labelled it, or as the check itself says: "which you have", or as many years as the ad asks for), or a
// penultimate-or-final-year requirement when they're in that year of study.
export function checkProblem(note: string, labelledMet = false, meetsStudyYear = false): string | null {
  return noteProblem(note) ?? (namesMetRequirement(note, labelledMet, meetsStudyYear) ? MET_REQUIREMENT : null);
}

// Whether a check is about a requirement they meet, however it's worded: its style isn't checked.
function namesMetRequirement(note: string, labelledMet: boolean, meetsStudyYear: boolean): boolean {
  if (labelledMet || SAYS_THEY_MEET.test(note) || saysRequirementMet(note) || (meetsStudyYear && STUDY_YEAR.test(note))) return true;
  const asked = note.match(ASKED_YEARS);
  const theirs = note.match(THEIR_YEARS);
  return (
    !!asked && !!theirs && asked.index! < theirs.index! && inYears(yearsIn(theirs[1]!), theirs[2]!) >= inYears(Number(asked[1]), asked[2]!)
  );
}

// The banned words and their forms, for the prompt: "align" (aligns, aligned, aligning, alignment), ...
export function bannedWordList(): string {
  return BANNED_WORDS.map(({ word, forms }) => `"${word}" (${forms.map((form) => `"${form}"`).join(", ")})`).join(", ");
}

// Plain words for the banned ones, for a note that has to be kept when its rewrite didn't come back usable.
const PLAIN_WORDS: [RegExp, string][] = [
  [/\baligns with\b/gi, "fits"],
  [/\baligned with\b/gi, "in line with"],
  [/\baligning with\b/gi, "matching"],
  [/\balign(s|ed|ing|ment|ments)?\b/gi, "fit"],
  [/\bleverages\b/gi, "uses"],
  [/\bleveraged\b/gi, "used"],
  [/\bleveraging\b/gi, "using"],
  [/\bleverage\b/gi, "use"],
  [/\brobust(ly|ness)?\b/gi, "solid"],
  [/\bpassionate(ly)?\b/gi, "keen"],
  [/\bpassions?\b/gi, "interest"],
  [/\bdynamic(s|ally)?\b/gi, "fast-moving"],
  [/\bsynerg(y|ies|istic)\b/gi, "fit"],
  [/\b(proven )?track records?\b/gi, "record"],
  [/\bexcellent opportunit(y|ies)\b/gi, "good opening"],
  [/\b(well|ideally)[ -]suited\b/gi, "suited"],
  [/\bperfectly suited\b/gi, "suited"],
  [/\bperfect (fit|match)\b/gi, "close fit"],
  [/\bperfect for\b/gi, "good for"],
  [/\bgreat (fit|match)\b/gi, "good fit"],
];

const withPlainWords = (note: string) => PLAIN_WORDS.reduce((text, [pattern, plain]) => text.replace(pattern, plain), note);
const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// The note with banned words swapped for plain ones and any sentence, or trailing clause, that raises a banned topic,
// asks them something or gives advice taken out, or null when what's left isn't a complete sentence with no problem.
// Only trailing clauses go, so what's kept is always the start of a sentence, never a "which ..." from its middle.
function cleaned(note: string): string | null {
  const plain = withPlainWords(note).trim();
  if (!noteProblem(plain)) return plain;
  const sentences = plain.split(/(?<=[.!?])\s+/).filter((sentence) => !noteProblem(sentence));
  if (sentences.length > 0) return withoutProblem(sentences.join(" "));
  const clauses = plain.split(/(?:,|;|\s+[—–])\s+/);
  const firstBroken = clauses.findIndex((clause) => ruleProblem(clause) !== null);
  return firstBroken > 0 ? withoutProblem(clauses.slice(0, firstBroken).join(", ")) : null;
}

function withoutProblem(text: string): string | null {
  const kept = capitalised(text.trim().replace(/[,;:]\s*$/, ""));
  return noteProblem(kept) ? null : kept;
}

// The closest version of a note that can be shown, for a card's last match or check: the first candidate (a rewrite,
// then the original) that cleans up to a complete sentence with no problem, or else the original (the last candidate)
// with plain words, so the card is never left without one and never shows a fragment.
export function closestAcceptable(...candidates: string[]): string {
  for (const candidate of candidates) {
    const text = cleaned(candidate);
    if (text) return text;
  }
  return capitalised(withPlainWords(candidates.at(-1)!).trim());
}

function saysRequirementMet(note: string): boolean {
  const met = note.match(MEETS_REQUIREMENT);
  return !!met && !NEGATED.test(note.slice(0, met.index));
}

// A check that names an amount of experience the job requires and they don't have, which caps the score at 70. A
// year-of-study rule or a course's length isn't experience, and a requirement they meet isn't missing, but a check held
// back only for its wording still names a requirement they lack.
export function missesRequiredExperience(check: string, meetsStudyYear = false): boolean {
  if (!REQUIRED_YEARS.test(check) || DESIRABLE.test(check) || STUDY_YEAR.test(check) || COURSE_YEARS.test(check)) return false;
  return !namesMetRequirement(check, false, meetsStudyYear);
}
