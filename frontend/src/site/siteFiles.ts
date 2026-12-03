// Built into robots.txt, sitemap.xml and the page's link tags from VITE_SITE_URL, the site's public address. Without
// it, the build leaves out the sitemap and the absolute URLs that link previews need.

export function siteUrlFrom(raw: string | undefined): string | null {
  const trimmed = raw?.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  const url = new URL(trimmed);
  if (url.origin !== trimmed) throw new Error(`VITE_SITE_URL must be an origin such as https://example.com, got "${raw}"`);
  return trimmed;
}

export function robotsTxt(siteUrl: string | null): string {
  return ["User-agent: *", "Allow: /", ...(siteUrl ? [`Sitemap: ${siteUrl}/sitemap.xml`] : [])].join("\n") + "\n";
}

// The feed is the only page to index: the legal pages are drafts, and everything else needs an account.
export function sitemapXml(siteUrl: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    `  <url><loc>${siteUrl}/</loc><changefreq>daily</changefreq></url>`,
    "</urlset>",
    "",
  ].join("\n");
}

export function absoluteTags(siteUrl: string | null): string {
  if (!siteUrl) return "";
  return [
    `<link rel="canonical" href="${siteUrl}/" />`,
    `<meta property="og:url" content="${siteUrl}/" />`,
    `<meta property="og:image" content="${siteUrl}/og-image.png" />`,
    `<meta name="twitter:image" content="${siteUrl}/og-image.png" />`,
  ].join("\n    ");
}
