import { jobDescription } from "./jobDescription.js";

const MAX_SCORING_CHARS = 1_500;

type Side = "involves" | "requires" | "boilerplate";

// Headings by what follows them. Requires is tried first ("About you" isn't an "about us"), then involves, then
// boilerplate; a heading matching none of them is read as part of the section it's in.
const HEADINGS: [Side, RegExp][] = [
  [
    "requires",
    /^(requirements?|(key |minimum |essential |desirable |preferred |the )?(qualifications?|requirements|criteria)|about you|essential( criteria| skills| requirements)?|desirable( criteria| skills)?|(key |required |your )?skills( and| &|\/)? ?(experience|qualifications|required)?( required)?|experience( required)?|what you('ll|’ll| will)? (need|bring|have)|what you bring|you('ll|’ll| will)? (need|bring|have)|who you are|eligibility( criteria)?|(our )?ideal (candidate|.* will have)|(what )?we('re|’re| are) looking for|to be successful.*|the qualities.*|let('s|’s) talk about you|nice to haves?|bonus points.*|(position|other|additional) requirements|selection criteria|competencies|profile|must[- ]haves?|pre-employment checks?|how (can|do) i be successful.*|what makes a difference for us\??|the qualifications.*|what('s|’s) required|what('s|’s) preferred|requirements include)$/i,
  ],
  [
    "involves",
    /^(about the (role|opportunity|position|job|team)|the (role|opportunity|position|team)|your (role|opportunity|day|team|part in .*)|role (overview|summary|description|purpose)|position (summary|description|purpose|overview)|job (description|purpose|summary|duties)|(key |core |your |main |the )?(responsibilit(y|ies)|accountabilit(y|ies)|duties|tasks|activities)( areas| include)?|what you('ll|’ll| will) (do|own|be doing|achieve|work on)|what you will do and achieve|in this role.*|how you('ll|’ll| will) make (a difference|an impact)|how will you make an impact\??|a day in the life.*|day[- ]to[- ]day|(our |the )?tech(nology)? stack|meet the team|your role will include|.* you will:)$/i,
  ],
  [
    "boilerplate",
    /^(about (us|[A-Z][\w&.' -]{0,40})|who (we are|is .*)|our (story|company|culture|values|mission|benefits|offer|commitment.*)|company (overview|description)|why (join|work|you('ll|’ll) love|choose).*|(the )?benefits.*|perks.*|what we offer|we offer|what('s|’s) (on offer|in it for you)|what you('ll|’ll| will) (get|receive|enjoy)|how to apply|apply( now)?|next steps|interested\??|ready to .*|equal (employment )?opportunit.*|diversity.*|inclusion.*|eeo.*|come as you are|everyone matters|bring all of you.*|life at .*|additional information.*|privacy.*|reconciliation.*|code of conduct.*|child safe.*|safeguarding.*|closing date.*|application close.*|interview process|our process.*|working hours|location|language|what drives us|freedom to grow.*)$/i,
  ],
];

// Sentences that are boilerplate wherever they appear, heading or not.
const BOILERPLATE_LINE =
  /\b(equal opportunity employer|we (welcome|encourage) applications from|aboriginal and(\/or)? torres strait islander (people|peoples|applicants)|reasonable adjustments?|regardless of (race|age|gender)|without regard to|privacy (policy|statement)|#LI-[A-Z0-9]+|no agencies|applications? (close|closing))\b/i;

// The heading's side when the line is a heading, or null.
export function headingSide(line: string): Side | null {
  const text = line
    .trim()
    .replace(/[:：]\s*$/, "")
    .replace(/^[#*\s]+|[*\s]+$/g, "");
  if (text.length === 0 || text.length > 70 || /^[-•*\d]/.test(line.trim())) return null;
  if (/[.!]$/.test(text) && !/:\s*$/.test(line)) return null; // a sentence, not a heading
  for (const [side, pattern] of HEADINGS) if (pattern.test(text)) return side;
  return null;
}

// The ad for Gemini, cut to maxChars: what the job involves (for matches) and what it requires (for checks), half the
// space each, with whichever side is short giving the other the rest. Lines keep their order, and space left over goes to
// the opening. Boilerplate (about us, benefits, how to apply, EEO statements) is dropped first. An ad with neither side
// headed is its opening, cut as before.
export function scoringDescription(raw: unknown, maxChars = MAX_SCORING_CHARS): string {
  return pickSides(jobDescription(raw, Infinity), maxChars);
}

export function pickSides(text: string, maxChars: number): string {
  const lines: { text: string; side: Side | "opening" }[] = [];
  let side: Side | "opening" = "opening";
  for (const line of text.split("\n")) {
    if (line.trim() === "" || BOILERPLATE_LINE.test(line)) continue;
    side = headingSide(line) ?? side;
    if (side !== "boilerplate") lines.push({ text: line, side });
  }
  const indexes = (of: Side | "opening") => lines.flatMap((line, i) => (line.side === of ? [i] : []));
  const lengthOf = (of: number[]) => of.reduce((sum, i) => sum + lines[i]!.text.length + 1, 0);
  const involves = indexes("involves");
  const requires = indexes("requires");
  const all = lines.map((_, i) => i);
  if (involves.length === 0 && requires.length === 0) return joined(take(lines, all, maxChars), all.length);

  const room = maxChars - 2; // for a closing "…" line
  const [involvesLength, requiresLength] = [lengthOf(involves), lengthOf(requires)];
  const chosen = new Map(take(lines, involves, involvesRoom(involvesLength, requiresLength, room)));
  for (const [i, line] of take(lines, requires, room - charsOf(chosen))) chosen.set(i, line);
  for (const [i, line] of take(lines, indexes("opening"), room - charsOf(chosen))) chosen.set(i, line);
  return joined(chosen, all.length);
}

const charsOf = (chosen: Map<number, string>) => [...chosen.values()].reduce((sum, line) => sum + line.length + 1, 0);

// The lines at these indexes, in order, while they fit. The first line that doesn't fit is cut at a word if a useful
// part of it does.
function involvesRoom(involvesLength: number, requiresLength: number, room: number): number {
  const half = Math.floor(room / 2);
  if (involvesLength <= half) return involvesLength;
  if (requiresLength <= half) return room - requiresLength;
  return half;
}

function take(lines: { text: string }[], indexes: number[], budget: number): [number, string][] {
  const taken: [number, string][] = [];
  let used = 0;
  for (const i of indexes) {
    const line = lines[i]!.text;
    if (used + line.length + 1 <= budget) {
      taken.push([i, line]);
      used += line.length + 1;
      continue;
    }
    const room = budget - used - 2; // the newline and "…"
    if (room >= 40) taken.push([i, `${wordCut(line, room)}…`]);
    break;
  }
  return taken;
}

function wordCut(text: string, room: number): string {
  const part = text.slice(0, room);
  const space = part.lastIndexOf(" ");
  return space > room * 0.6 ? part.slice(0, space) : part;
}

// The chosen lines in their original order, marked as cut short when lines were left out.
function joined(chosen: Map<number, string> | [number, string][], total: number): string {
  const kept = [...new Map(chosen)].sort(([a], [b]) => a - b).map(([, line]) => line);
  const text = kept.join("\n");
  return kept.length < total && !text.endsWith("…") ? `${text}\n…` : text;
}
