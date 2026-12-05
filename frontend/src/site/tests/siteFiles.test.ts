import { describe, expect, it } from "vitest";
import { absoluteTags, robotsTxt, siteUrlFrom, sitemapXml } from "../siteFiles";

describe("site files", () => {
  it("reads the site's origin and rejects anything else", () => {
    expect(siteUrlFrom(undefined)).toBeNull();
    expect(siteUrlFrom(" https://applyahead.example/ ")).toBe("https://applyahead.example");
    expect(() => siteUrlFrom("https://applyahead.example/app")).toThrow(/VITE_SITE_URL/);
  });

  it("points robots.txt at the sitemap once the site's address is known", () => {
    expect(robotsTxt(null)).toBe("User-agent: *\nAllow: /\n");
    expect(robotsTxt("https://applyahead.example")).toContain("Sitemap: https://applyahead.example/sitemap.xml");
  });

  it("lists the feed in the sitemap", () => {
    expect(sitemapXml("https://applyahead.example")).toContain("<loc>https://applyahead.example/</loc>");
  });

  it("gives link previews an absolute image and canonical address", () => {
    expect(absoluteTags(null)).toBe("");
    const tags = absoluteTags("https://applyahead.example");
    expect(tags).toContain('<meta property="og:image" content="https://applyahead.example/og-image.png" />');
    expect(tags).toContain('<link rel="canonical" href="https://applyahead.example/" />');
  });
});
