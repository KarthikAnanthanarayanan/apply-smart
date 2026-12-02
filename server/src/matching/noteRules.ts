// Words a note must never use, in every form: the prompt lists them, and a note Gemini still writes them in is rewritten.
export const BANNED_WORDS: { word: string; forms: string[]; pattern: RegExp }[] = [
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

// Why a note can't be shown as written, or null when it can.
export function noteProblem(note: string): string | null {
  const banned = BANNED_WORDS.find(({ pattern }) => pattern.test(note));
  if (banned) return `uses "${note.match(banned.pattern)![0]}", a banned word`;
  const topic = note.match(NEVER_MENTIONED);
  if (topic) return `mentions "${topic[0]}", a topic notes never raise (location, travel, rosters, work rights or security clearance)`;
  if (QUESTION_OR_ADVICE.some((pattern) => pattern.test(note)))
    return "asks them something or gives advice instead of stating a fact about the job and their resume";
  return null;
}

// The banned words and their forms, for the prompt: "align" (aligns, aligned, aligning, alignment), ...
export function bannedWordList(): string {
  return BANNED_WORDS.map(({ word, forms }) => `"${word}" (${forms.map((form) => `"${form}"`).join(", ")})`).join(", ");
}
