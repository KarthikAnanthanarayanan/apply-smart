// An opening tag longer than this is junk, not markup to read. (No tag is copied twice, so it doesn't bound the time.)
const MAX_TAG_CHARS = 200_000;

export interface Element {
  open: string; // the opening tag, "<a href=...>"
  inner: string | null; // what follows it up to its closing tag, or null when it's never closed
  start: number; // where the opening tag starts
  end: number; // just past the closing tag (past the opening tag when there's none)
}

// Each <tag ...> in a page, with its content up to the first closing tag after it, in time linear in the page's length.
// A lazy regex such as /<a\b[^>]*>([\s\S]*?)<\/a>/ rescans the rest of the page for every unclosed tag, and pages
// are other sites' to write. As with that regex, an element's content isn't searched for more elements.
export function* elements(html: string, tag: string): Generator<Element> {
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()); // ASCII only: keeps every index
  const start = `<${tag.toLowerCase()}`;
  const close = `</${tag.toLowerCase()}`;
  let at = 0;
  let gt = -1; // the first ">" at or after at, kept while it still is
  let closeAt = -2; // the first closing tag after the last opening tag, kept while it still is; -1 when there's none
  let closeGt = -1;
  for (;;) {
    at = lower.indexOf(start, at);
    if (at === -1) return;
    const next = lower.charAt(at + start.length);
    if (next !== ">" && next !== "/" && !/\s/.test(next)) {
      at += start.length;
      continue;
    }
    if (gt < at) gt = lower.indexOf(">", at);
    if (gt === -1) return;
    if (gt - at > MAX_TAG_CHARS) {
      at += start.length;
      continue;
    }
    const open = html.slice(at, gt + 1);
    if (closeAt !== -1 && closeAt < gt) closeAt = closingTag(lower, close, gt);
    if (closeAt === -1) {
      yield { open, inner: null, start: at, end: gt + 1 };
      at = gt + 1;
      continue;
    }
    if (closeGt < closeAt) closeGt = lower.indexOf(">", closeAt);
    const end = closeGt === -1 ? html.length : closeGt + 1;
    yield { open, inner: html.slice(gt + 1, closeAt), start: at, end };
    at = closeAt + close.length;
  }
}

// Where the first "</tag" that ends the tag's name ("</a>", not "</abbr>") starts at or after from, or -1.
function closingTag(lower: string, close: string, from: number): number {
  for (let at = lower.indexOf(close, from); at !== -1; at = lower.indexOf(close, at + close.length)) {
    const next = lower.charAt(at + close.length);
    if (next === ">" || next === "/" || /\s/.test(next) || next === "") return at;
  }
  return -1;
}

// The content of the first <tag> that's closed, or null.
export function firstInner(html: string, tag: string): string | null {
  for (const element of elements(html, tag)) if (element.inner !== null) return element.inner;
  return null;
}

// The text with every closed <tag>...</tag> replaced by a space.
export function withoutElements(html: string, tag: string): string {
  let out = "";
  let last = 0;
  for (const element of elements(html, tag)) {
    if (element.inner === null) continue;
    out += `${html.slice(last, element.start)} `;
    last = element.end;
  }
  return out + html.slice(last);
}

// Text with no HTML, markdown, emoji or control characters: what's left can't run or render as anything but text.
export function cleanText(value: string): string {
  return withoutElements(withoutElements(value, "script"), "style")
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/<[^>]*>?/g, " ")
    .replace(
      /&(amp|lt|gt|quot|#39|apos|nbsp);/g,
      (_, e: string) => ({ amp: "&", lt: " ", gt: " ", quot: '"', "#39": "'", apos: "'", nbsp: " " })[e]!,
    )
    .replace(/&#?[a-z0-9]+;/gi, " ")
    .replace(/!?\[([^[\]\n]{0,500})\]\([^()\n]{0,2000}\)/g, "$1") // bounded, no nesting: stray brackets can't rescan the text
    .replace(/(\*\*|__|~~|`+|^#+\s*|^>\s*)/gm, "")
    .replace(/[<>]/g, " ")
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}️​-‍⁠]/gu, "")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
