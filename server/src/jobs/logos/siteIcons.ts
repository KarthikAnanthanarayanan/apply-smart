// The icons a home page names for itself, best first: its <link rel="icon"> and apple-touch-icon tags and its web app
// manifest's icons, largest first, then the places browsers look without being told (/apple-touch-icon.png,
// /favicon.ico). A mask-icon is one colour on nothing, so it's left out.

export interface IconLink {
  url: string;
  size: number; // the size the page declares, 0 when it doesn't say
}

const APPLE_TOUCH_SIZE = 180; // what an apple-touch-icon is when its tag doesn't say

function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of tag.matchAll(/([a-z-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    found[match[1]!.toLowerCase()] = decodeEntities(match[3] ?? match[4] ?? match[5] ?? "");
  }
  return found;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function absolute(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

// The largest size in a sizes attribute ("16x16 32x32", "any" for a vector).
function declaredSize(sizes: string | undefined, href: string): number {
  if (sizes?.toLowerCase().includes("any") || /\.svgz?(\?|$)/i.test(href)) return 1024;
  const sides = [...(sizes ?? "").matchAll(/(\d+)\s*x\s*(\d+)/gi)].map((match) => Math.min(Number(match[1]), Number(match[2])));
  return sides.length > 0 ? Math.max(...sides) : 0;
}

export interface HomePage {
  icons: IconLink[];
  manifest: string | null;
  names: string[]; // the page's title and site name, to tell whether it's the company's
}

export function readHomePage(html: string, base: string): HomePage {
  const head = html.slice(0, 200_000);
  const icons: IconLink[] = [];
  let manifest: string | null = null;
  for (const [tag] of head.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    const rel = (attrs.rel ?? "").toLowerCase().split(/\s+/);
    const url = attrs.href ? absolute(attrs.href, base) : null;
    if (!url) continue;
    if (rel.includes("manifest")) manifest ??= url;
    if (rel.includes("mask-icon") || !rel.some((word) => word === "icon" || word.startsWith("apple-touch-icon"))) continue;
    const size = declaredSize(attrs.sizes, url) || (rel.some((word) => word.startsWith("apple-touch-icon")) ? APPLE_TOUCH_SIZE : 0);
    icons.push({ url, size });
  }
  const names: string[] = [];
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(head)?.[1];
  if (title) names.push(decodeEntities(title).trim());
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    if ((key === "og:site_name" || key === "application-name" || key === "og:title") && attrs.content) names.push(attrs.content.trim());
  }
  return { icons, manifest, names };
}

export function manifestIcons(json: unknown, base: string): IconLink[] {
  const icons = typeof json === "object" && json !== null && Array.isArray((json as { icons?: unknown }).icons) ? (json as { icons: unknown[] }).icons : [];
  return icons.flatMap((icon) => {
    if (typeof icon !== "object" || icon === null) return [];
    const { src, sizes, purpose } = icon as { src?: unknown; sizes?: unknown; purpose?: unknown };
    if (typeof src !== "string" || (typeof purpose === "string" && purpose.includes("monochrome"))) return [];
    const url = absolute(src, base);
    return url ? [{ url, size: declaredSize(typeof sizes === "string" ? sizes : undefined, url) }] : [];
  });
}

// Every icon to try, largest first, then the places browsers look by default; each URL once.
export function iconsToTry(found: IconLink[], origin: string): string[] {
  const sorted = [...found].sort((a, b) => b.size - a.size);
  const fallbacks = ["/apple-touch-icon.png", "/favicon.ico"].map((path) => new URL(path, origin).href);
  return [...new Set([...sorted.map((icon) => icon.url), ...fallbacks])];
}
