import { isRecord, stringOrNull } from "../boards/shared/http.js";

// The board fields jobDescription reads an ad's text from.
export const AD_TEXT_KEYS = ["descriptionPlain", "content", "description", "content_html", "lists", "additionalPlain"] as const;

// A job's description as plain text from its stored board data, cut at a word to maxChars. Empty when there is none
// (a Workday or BambooHR job whose description hasn't been fetched yet).
export function jobDescription(raw: unknown, maxChars = Infinity): string {
  if (!isRecord(raw)) return "";
  const plain = stringOrNull(raw.descriptionPlain); // Lever, Ashby
  // Greenhouse's content is HTML escaped once more ("&lt;p&gt;"), so entities are decoded before tags are removed.
  const html = stringOrNull(raw.content) ?? stringOrNull(raw.description) ?? stringOrNull(raw.content_html); // description: also Workday, BambooHR
  const text = plain ?? (html ? htmlToText(decodeEntities(html)) : "");
  // Lever keeps requirements and responsibilities in lists: [{ text: "Requirements", content: "<li>…</li>" }], and its
  // closing section (often requirements or benefits) in additionalPlain.
  const lists = (Array.isArray(raw.lists) ? raw.lists : []).filter(isRecord).map((list) => {
    const content = stringOrNull(list.content);
    return [stringOrNull(list.text) ?? "", content ? htmlToText(content) : ""].filter(Boolean).join("\n");
  });
  const description = [text, ...lists, stringOrNull(raw.additionalPlain) ?? ""].filter(Boolean).join("\n");
  if (description.length <= maxChars) return description;
  const cut = description.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > maxChars * 0.8 ? cut.slice(0, lastSpace) : cut}…`;
}

// A tag ends at its ">" or, unclosed, before the next "<". Matching up to any later ">" scanned the rest of the text from
// every "<", taking seconds on a long description with unclosed ones ("<<<<...").
export function htmlToText(html: string): string {
  // Each <script> or <style> element goes first. An opening tag with no closing one is left for the tag stripping.
  // Searching for a missing closing tag from every opening tag ("<script><script>...") was quadratic: a few MB took
  // minutes.
  const open = /<(script|style)[^<>]*>/gi;
  const unclosed = new Set<string>(); // no closing tag after the last search, so none after any later opening tag
  let withoutScripts = "";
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
    withoutScripts += `${html.slice(kept, match.index)} `;
    kept = open.lastIndex = end.index + end[0].length;
  }
  const text = (withoutScripts + html.slice(kept))
    .replace(/<li[^<>]*>/gi, "\n- ")
    .replace(/<(br|\/p|\/div|\/h\d|\/li|\/ul|\/ol)[^<>]*>/gi, "\n")
    .replace(/<[^<>]+>/g, " ");
  return decodeEntities(text)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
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

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const point = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (!Number.isFinite(point) || point > 0x10ffff) return entity;
      // As browsers read them: NUL and a lone surrogate, which Postgres can't store, are the replacement character.
      return point === 0 || (point >= 0xd800 && point <= 0xdfff) ? "\ufffd" : String.fromCodePoint(point);
    }
    const name = code.toLowerCase();
    return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name]! : entity; // not "&constructor;"
  });
}
