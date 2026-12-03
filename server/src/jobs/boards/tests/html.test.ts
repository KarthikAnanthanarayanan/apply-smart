import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { linksIn, namesEmployer, searchForms } from "../../lists/employerSites.js";
import { readAd } from "../../lists/verifyAd.js";
import { cleanText } from "../githubList.js";
import { elements } from "../shared/html.js";
import { jobPostings } from "../shared/jsonLd.js";

// Pages are other sites' to write: reading one must take time in proportion to its length, whatever its markup.
function fast(what: string, run: () => unknown): void {
  const started = Date.now();
  run();
  assert.ok(Date.now() - started < 500, `${what}: ${Date.now() - started}ms`);
}

describe("elements", () => {
  it("reads each element's opening tag and content, whatever the case, up to its first closing tag", () => {
    const html = `<p><A HREF="/a">One</A> <a\nhref='/b' class=x>Two <b>bold</b></a><abbr>no</abbr><a>open`;
    assert.deepEqual(
      [...elements(html, "a")].map((e) => [e.open, e.inner]),
      [
        ['<A HREF="/a">', "One"],
        ["<a\nhref='/b' class=x>", "Two <b>bold</b>"],
        ["<a>", null],
      ],
    );
  });
});

describe("reading hostile pages", () => {
  const MB = 1_000_000;
  it("takes linear time on unclosed, unended and nested tags", () => {
    fast("links in unclosed <a>", () => linksIn(`<a href="/x">`.repeat(MB / 12), "https://acme.com.au/"));
    fast("links in unended <a", () => linksIn(`<a href="/x" `.repeat(MB / 12), "https://acme.com.au/"));
    fast("nested <a>", () => linksIn(`<a href="/x">`.repeat(MB / 12) + "</a>", "https://acme.com.au/"));
    fast("forms", () => searchForms(`<form><input name=q>`.repeat(MB / 20), "https://acme.com.au/"));
    fast("titles", () => namesEmployer(`<title>`.repeat(MB / 7) + `<meta property="og:site_name" `.repeat(MB / 30), "Acme"));
    fast("ad", () => readAd(`<h1>`.repeat(MB / 4) + `<title>`.repeat(MB / 7), "https://acme.com.au/jobs/1"));
    fast("json-ld", () => jobPostings(`<script type="application/ld+json">`.repeat(MB / 35)));
    fast("text", () => cleanText(`<script>`.repeat(MB / 8) + "[".repeat(MB) + "](".repeat(MB / 2)));
  });

  it("reads ordinary pages as before", () => {
    assert.deepEqual(
      linksIn(`<a href="/careers">Careers &amp; jobs</a><a href="#top">Top</a><a href="javascript:x">X</a>`, "https://acme.com.au/"),
      [{ url: "https://acme.com.au/careers", text: "Careers & jobs" }],
    );
    assert.deepEqual(searchForms(`<form action="/search" method="get"><input type="text" name="q"></form>`, "https://acme.com.au/"), [
      "https://acme.com.au/search?q={q}",
    ]);
    assert.ok(namesEmployer(`<html><head><title>Acme Careers | Home</title></head>`, "Acme"));
    assert.ok(namesEmployer(`<meta property="og:site_name" content="Acme Group"><title>Home</title>`, "Acme"));
    assert.equal(cleanText("Hi <script>bad()</script><style>x{}</style>[there](http://x) <b>you</b>"), "Hi there you");
    const posting = { "@type": "JobPosting", title: "Analyst" };
    assert.deepEqual(jobPostings(`<script type="application/ld+json">${JSON.stringify(posting)}</script>`), [posting]);
  });
});

describe("from the fix review", () => {
  it("doesn't take a longer tag's closing tag for the element's own", () => {
    assert.deepEqual(
      linksIn(`<a href="/jobs/1">Graduate <abbr>IT</abbr> Analyst</a>`, "https://acme.com.au/").map((link) => link.text),
      ["Graduate IT Analyst"],
    );
  });

  it("reads an element whose opening tag is long", () => {
    const open = `<a href="/jobs/2" data-state="${"x".repeat(20_000)}">`;
    assert.deepEqual(
      linksIn(`${open}Analyst</a>`, "https://acme.com.au/").map((link) => link.url),
      ["https://acme.com.au/jobs/2"],
    );
  });
});
