import { describe, expect, it } from "vitest";
import { absoluteTags, robotsTxt, siteUrlFrom, sitemapXml } from "./siteFiles";

describe("site files", () => {
  it("reads the site's origin and rejects anything else", () => {
    expect(siteUrlFrom(undefined)).toBeNull();
    expect(siteUrlFrom(" https://applysmart.example/ ")).toBe("https://applysmart.example");
    expect(() => siteUrlFrom("https://applysmart.example/app")).toThrow(/VITE_SITE_URL/);
  });

  it("points robots.txt at the sitemap once the site's address is known", () => {
    expect(robotsTxt(null)).toBe("User-agent: *\nAllow: /\n");
    expect(robotsTxt("https://applysmart.example")).toContain("Sitemap: https://applysmart.example/sitemap.xml");
  });

  it("lists the feed in the sitemap", () => {
    expect(sitemapXml("https://applysmart.example")).toContain("<loc>https://applysmart.example/</loc>");
  });

  it("gives link previews an absolute image and canonical address", () => {
    expect(absoluteTags(null)).toBe("");
    const tags = absoluteTags("https://applysmart.example");
    expect(tags).toContain('<meta property="og:image" content="https://applysmart.example/og-image.png" />');
    expect(tags).toContain('<link rel="canonical" href="https://applysmart.example/" />');
  });
});
