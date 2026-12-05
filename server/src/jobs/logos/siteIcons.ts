// The icons a home page names for itself, best first: its <link rel="icon"> and apple-touch-icon tags and its web app
// manifest's icons, largest first, then /apple-touch-icon.png, the logos it names (a Windows tile image, its
// schema.org logo, a social image whose address says "logo"), and /favicon.ico last. A mask-icon is one colour on
// nothing, so it's left out; an icon declared under 64px is too small to use, so it isn't fetched.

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
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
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
  logos: string[]; // images the page names as its logo, tried after its icons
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
  const logos: string[] = [];
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(head)?.[1];
  if (title) names.push(decodeEntities(title).trim());
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    if (!attrs.content) continue;
    if (key === "og:site_name" || key === "application-name" || key === "og:title") names.push(attrs.content.trim());
    const image =
      key === "msapplication-tileimage" || (key === "og:image" && /logo/i.test(attrs.content)) ? absolute(attrs.content, base) : null;
    if (image) logos.push(image);
  }
  for (const [, json] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const [, a, b] of json!.matchAll(/"logo"\s*:\s*(?:"([^"]+)"|\{[^}]*?"url"\s*:\s*"([^"]+)")/g)) {
      const image = absolute((a ?? b)!.replace(/\\\//g, "/"), base);
      if (image) logos.push(image);
    }
  }
  return { icons, logos, manifest, names };
}

export function manifestIcons(json: unknown, base: string): IconLink[] {
  const icons =
    typeof json === "object" && json !== null && Array.isArray((json as { icons?: unknown }).icons)
      ? (json as { icons: unknown[] }).icons
      : [];
  return icons.flatMap((icon) => {
    if (typeof icon !== "object" || icon === null) return [];
    const { src, sizes, purpose } = icon as { src?: unknown; sizes?: unknown; purpose?: unknown };
    if (typeof src !== "string" || (typeof purpose === "string" && purpose.includes("monochrome"))) return [];
    const url = absolute(src, base);
    return url ? [{ url, size: declaredSize(typeof sizes === "string" ? sizes : undefined, url) }] : [];
  });
}

const MIN_DECLARED = 64;
const MAX_DECLARED = 6; // a page may name a dozen sizes of one icon: the largest few are enough
const MAX_LOGOS = 3;

// The icons a site builder gives a site that has none of its own: WordPress's "W", Squarespace's, Wix's and Webflow's.
// They aren't the company's logo.
const BUILDER_ICON =
  /\/wp-includes\/images\/w-logo|\/universal\/default-favicon|\/\/(?:www\.)?wix\.com\/favicon|website-files\.com\/img\/(?:favicon|webclip)/i;

export function isBuilderIcon(url: string): boolean {
  return BUILDER_ICON.test(url);
}

// Every image to try, best first; each URL once.
export function iconsToTry(found: IconLink[], logos: string[], origin: string): string[] {
  const sorted = found.filter((icon) => icon.size === 0 || icon.size >= MIN_DECLARED).sort((a, b) => b.size - a.size);
  const at = (path: string) => new URL(path, origin).href;
  const declared = [...new Set(sorted.map((icon) => icon.url))].slice(0, MAX_DECLARED);
  const all = [...declared, at("/apple-touch-icon.png"), ...logos.slice(0, MAX_LOGOS), at("/favicon.ico")];
  return [...new Set(all)].filter((url) => !isBuilderIcon(url));
}
