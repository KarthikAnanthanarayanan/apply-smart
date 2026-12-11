// An opening tag longer than this is junk, not markup to read. (No tag is copied twice, so it doesn't bound the time.)
const MAX_TAG_CHARS = 200_000;

interface Element {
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
    // The first "</tag" that ends the tag's name ("</a>", not "</abbr>") after the opening tag, or -1.
    if (closeAt !== -1 && closeAt < gt) {
      closeAt = lower.indexOf(close, gt);
      while (closeAt !== -1 && !/^([>/\s]|$)/.test(lower.charAt(closeAt + close.length))) {
        closeAt = lower.indexOf(close, closeAt + close.length);
      }
    }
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
