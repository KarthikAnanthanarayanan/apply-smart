import { isRecord, stringOrNull } from "../boards/shared/http.js";

const MAX_DESCRIPTION_CHARS = 1_500;

// A job's description as plain text from its stored board data, cut to maxChars. Empty when there is none
// (a Workday or BambooHR job whose description hasn't been fetched yet).
export function jobDescription(raw: unknown, maxChars = MAX_DESCRIPTION_CHARS): string {
  if (!isRecord(raw)) return "";
  const plain = stringOrNull(raw.descriptionPlain); // Lever, Ashby
  // Greenhouse's content is HTML escaped once more ("&lt;p&gt;"), so entities are decoded before tags are removed.
  const html = stringOrNull(raw.content) ?? stringOrNull(raw.description) ?? stringOrNull(raw.content_html); // description: also Workday, BambooHR
  const text = plain ?? (html ? htmlToText(decodeEntities(html)) : "");
  // Lever's closing section (often requirements or benefits) is in additionalPlain. A GitHub list's role kept as the
  // list gives it has no description, only its key skills and maybe a salary.
  const parts = [text, ...leverLists(raw.lists), stringOrNull(raw.additionalPlain) ?? "", ...listedDetails(raw)];
  return truncate(parts.filter(Boolean).join("\n"), maxChars);
}

function listedDetails(raw: Record<string, unknown>): string[] {
  if (raw.source !== "list_role") return [];
  const skills = Array.isArray(raw.key_skills) ? raw.key_skills.filter((s): s is string => typeof s === "string") : [];
  const salary = stringOrNull(raw.salary);
  return [skills.length > 0 ? `Key skills: ${skills.join(", ")}` : "", salary ? `Salary: ${salary}` : ""];
}

// Lever keeps requirements and responsibilities in lists: [{ text: "Requirements", content: "<li>…</li>" }].
function leverLists(lists: unknown): string[] {
  if (!Array.isArray(lists)) return [];
  return lists.filter(isRecord).map((list) => {
    const heading = stringOrNull(list.text) ?? "";
    const content = stringOrNull(list.content);
    return [heading, content ? htmlToText(content) : ""].filter(Boolean).join("\n");
  });
}

// A tag ends at its ">" or, unclosed, before the next "<". Matching up to any later ">" scanned the rest of the text from
// every "<", taking seconds on a long description with unclosed ones ("<<<<...").
export function htmlToText(html: string): string {
  const text = dropScriptsAndStyles(html)
    .replace(/<li[^<>]*>/gi, "\n- ")
    .replace(/<(br|\/p|\/div|\/h\d|\/li|\/ul|\/ol)[^<>]*>/gi, "\n")
    .replace(/<[^<>]+>/g, " ");
  return decodeEntities(text)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
}

// Removes each <script> or <style> element. An opening tag with no closing one is left for the tag stripping. Searching
// for a missing closing tag from every opening tag ("<script><script>...") was quadratic: a few MB took minutes.
function dropScriptsAndStyles(html: string): string {
  const open = /<(script|style)[^<>]*>/gi;
  const unclosed = new Set<string>(); // no closing tag after the last search, so none after any later opening tag
  let text = "";
  let kept = 0;
  for (let match; (match = open.exec(html)); ) {
    const tag = match[1]!.toLowerCase();
    if (unclosed.has(tag)) continue;
    const close = new RegExp(`</${tag}>`, "gi");
    close.lastIndex = open.lastIndex;
    const end = close.exec(html);
    if (!end) {
      unclosed.add(tag);
      continue;
    }
    text += `${html.slice(kept, match.index)} `;
    kept = open.lastIndex = end.index + end[0].length;
  }
  return text + html.slice(kept);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  bull: "\u2022",
  middot: "\u00b7",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  deg: "\u00b0",
  times: "\u00d7",
  euro: "\u20ac",
  pound: "\u00a3",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const point = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }
    const name = code.toLowerCase();
    return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name]! : entity; // not "&constructor;"
  });
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > maxChars * 0.8 ? cut.slice(0, lastSpace) : cut}…`;
}
