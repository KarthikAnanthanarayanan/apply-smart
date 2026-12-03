import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  findEmployerSite,
  stateDomain,
  guessDomains,
  linksIn,
  namesEmployer,
  probeBoards,
  probeWorkday,
  searchForms,
  sitemapUrls,
  type Get,
} from "../employerSites.js";

// A fake web: each URL's page, every request recorded.
function web(pages: Record<string, string>, requested: string[] = []): Get {
  return async (url) => {
    requested.push(url);
    const text = pages[url];
    return text === undefined
      ? { ok: false, status: 404, reason: "HTTP 404", transient: false }
      : { ok: true, status: 200, url, text, contentType: text.startsWith("{") ? "application/json" : "text/html" };
  };
}

describe("guessDomains", () => {
  it("tries the joined name on Australian domains first", () => {
    const domains = guessDomains("Kraft Heinz Australia");
    assert.equal(domains[0], "kraftheinz.com.au");
    assert.ok(domains.includes("kraftheinz.com"));
    assert.ok(domains.includes("kraft-heinz.com.au"));
  });
});

describe("namesEmployer", () => {
  it("is true when the page title or site name is the employer", () => {
    assert.ok(namesEmployer("<title>ALDI Australia | Home</title>", "ALDI STORES LIMITED"));
    assert.ok(namesEmployer('<meta property="og:site_name" content="Westpac">', "Westpac Banking Corporation"));
    assert.ok(!namesEmployer("<title>Domain for sale</title>", "Acme"));
  });
});

describe("findEmployerSite", () => {
  it("finds the homepage that names the employer, its careers pages, boards, job sites and search", async () => {
    const requested: string[] = [];
    const get = web(
      {
        "https://www.acme.com.au/": `<title>Acme | Home</title><a href="/about">About</a><a href="/work-with-us">Careers</a>`,
        "https://www.acme.com.au/work-with-us": `<a href="/careers/graduates">Graduate program</a><a href="https://boards.greenhouse.io/acme">Open roles</a><a href="https://acme.pageuppeople.com/jobs">Search jobs</a><form action="/search" method="get"><input type="text" name="q"></form>`,
        "https://www.acme.com.au/careers/graduates": `<a href="/careers/graduates/data-analyst">Graduate Data Analyst</a>`,
      },
      requested,
    );
    const site = (await findEmployerSite("Acme Pty Ltd", get))!;
    assert.equal(site.origin, "https://www.acme.com.au");
    assert.deepEqual(site.boards, [{ jobBoard: "greenhouse", boardId: "acme" }]);
    assert.ok(site.hosts.has("acme.pageuppeople.com"));
    assert.deepEqual(site.searchUrls, ["https://www.acme.com.au/search?q={q}"]);
    assert.ok(
      site.links.some((l) => l.text === "Graduate Data Analyst"),
      "one level below the careers page",
    );
    assert.ok(requested.every((url) => /acme\.com\.au|pageuppeople/.test(url)));
  });

  it("is null when no guessed domain names the employer", async () => {
    assert.equal(await findEmployerSite("Acme", web({ "https://www.acme.com.au/": "<title>Parked domain</title>" })), null);
  });
});

describe("linksIn and searchForms", () => {
  it("reads web links only, resolved and cleaned", () => {
    const links = linksIn(
      `<a href="/a?x=1&amp;y=2#top"><b>Grad</b> role</a><a href="javascript:alert(1)">x</a><a href="mailto:a@b.c">m</a>`,
      "https://acme.com/careers/",
    );
    assert.deepEqual(links, [{ url: "https://acme.com/a?x=1&y=2", text: "Grad role" }]);
  });

  it("keeps GET search forms with a search field, not POST forms or logins", () => {
    assert.deepEqual(searchForms(`<form action="https://jobs.acme.com/search"><input name="keywords"></form>`, "https://acme.com"), [
      "https://jobs.acme.com/search?keywords={q}",
    ]);
    assert.deepEqual(searchForms(`<form method="post" action="/s"><input name="q"></form>`, "https://acme.com"), []);
    assert.deepEqual(searchForms(`<form action="/login"><input name="username"></form>`, "https://acme.com"), []);
  });
});

describe("sitemapUrls", () => {
  it("reads the sitemaps robots.txt names, job sitemaps of an index first", async () => {
    const get = web({
      "https://acme.com/robots.txt": "User-agent: *\nSitemap: https://acme.com/sitemap-index.xml\n",
      "https://acme.com/sitemap-index.xml": `<sitemapindex><sitemap><loc>https://acme.com/sitemap-pages.xml</loc></sitemap><sitemap><loc>https://acme.com/sitemap-jobs.xml</loc></sitemap></sitemapindex>`,
      "https://acme.com/sitemap-jobs.xml": `<urlset><url><loc>https://acme.com/jobs/1?a=1&amp;b=2</loc></url></urlset>`,
      "https://acme.com/sitemap-pages.xml": `<urlset><url><loc>https://acme.com/about</loc></url></urlset>`,
    });
    assert.deepEqual(await sitemapUrls("https://acme.com", get), ["https://acme.com/jobs/1?a=1&b=2", "https://acme.com/about"]);
  });

  it("falls back to /sitemap.xml", async () => {
    const get = web({ "https://acme.com/sitemap.xml": `<urlset><url><loc>https://acme.com/x</loc></url></urlset>` });
    assert.deepEqual(await sitemapUrls("https://acme.com", get), ["https://acme.com/x"]);
  });
});

describe("probeWorkday and probeBoards", () => {
  it("finds a Workday tenant's career sites from its robots.txt", async () => {
    const tried: string[] = [];
    const ids = await probeWorkday("Acme", async (origin) => {
      tried.push(origin);
      return origin === "https://acme.wd5.myworkdayjobs.com"
        ? {
            status: 200,
            text: "Sitemap: https://acme.wd5.myworkdayjobs.com/Acme_Careers/siteMap.xml\nSitemap: https://acme.wd5.myworkdayjobs.com/Graduates/siteMap.xml",
          }
        : { status: 422, text: "" };
    });
    assert.deepEqual(ids, ["acme.wd5/Acme_Careers", "acme.wd5/Graduates"]);
    assert.ok(tried.length <= 8 * 2);
  });

  it("probes the board APIs we may read, and never SmartRecruiters'", async () => {
    const requested: string[] = [];
    const found = await probeBoards("Acme", web({ "https://boards-api.greenhouse.io/v1/boards/acme": "{}" }, requested), async () => ({
      status: 404,
      text: "",
    }));
    assert.deepEqual(found, [{ jobBoard: "greenhouse", boardId: "acme" }]);
    assert.ok(!requested.some((url) => url.includes("smartrecruiters")));
  });
});

describe("stateDomain", () => {
  it("names a state government body's domain", () => {
    assert.equal(stateDomain("NSW Health"), "health.nsw.gov.au");
    assert.equal(stateDomain("Queensland Health"), "health.qld.gov.au");
    assert.equal(stateDomain("Department of Education Victoria"), "education.vic.gov.au");
    assert.equal(stateDomain("Acme"), null);
    assert.equal(guessDomains("NSW Health")[0], "health.nsw.gov.au");
  });
});

describe("findEmployerSite, more", () => {
  it("passes over a thin page that names the employer for a real site", async () => {
    const get = web({
      "https://www.hyatthotels.com.au/": "<title>Hyatt Hotels</title><a href='/x'>x</a>",
      "https://www.hyatt.com.au/": `<title>Hyatt</title>${Array.from({ length: 12 }, (_, i) => `<a href="/p${i}">p</a>`).join("")}`,
    });
    assert.equal((await findEmployerSite("Hyatt Hotels", get, ["hyatthotels.com.au", "hyatt.com.au"]))!.origin, "https://www.hyatt.com.au");
  });

  it("counts the site's subdomains as its own careers pages", async () => {
    const get = web({
      "https://www.health.nsw.gov.au/": `<title>NSW Health</title><a href="https://jobs.health.nsw.gov.au/">Careers</a>`,
      "https://jobs.health.nsw.gov.au/": `<a href="https://jobs.health.nsw.gov.au/job/1">Graduate Nurse</a>`,
    });
    const site = (await findEmployerSite("NSW Health", get, ["health.nsw.gov.au"]))!;
    assert.ok(site.links.some((l) => l.text === "Graduate Nurse"));
  });

  it("tries the first two words of a long name", () => {
    assert.ok(guessDomains("Mandarin Oriental Hotel Group").includes("mandarinoriental.com"));
  });
});

describe("guessDomains from hostile list text", () => {
  it("never makes a host from text that isn't a name", () => {
    for (const name of ["localhost#", "2130706433#", "2852039166#", "10#", "a+b#c"])
      for (const domain of guessDomains(name)) assert.match(domain, /^[a-z0-9-]*[a-z][a-z0-9-]*(\.[a-z]+)+$/, `${name} -> ${domain}`);
    assert.deepEqual(
      guessDomains("2852039166#").filter((d) => !/[a-z]/.test(d.split(".")[0]!)),
      [],
    );
  });
});
