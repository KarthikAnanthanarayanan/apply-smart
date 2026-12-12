import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { elements } from "../shared/html.js";
import { hiringOrganization } from "../shared/names.js";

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

function inner(html: string, tag: string) {
  return [...elements(html, tag)].map((e) => e.inner);
}

describe("reading hostile pages", () => {
  const MB = 1_000_000;
  it("takes linear time on unclosed, unended and nested tags", () => {
    fast("unclosed <a>", () => inner(`<a href="/x">`.repeat(MB / 12), "a"));
    fast("unended <a", () => inner(`<a href="/x" `.repeat(MB / 12), "a"));
    fast("nested <a>", () => inner(`<a href="/x">`.repeat(MB / 12) + "</a>", "a"));
    fast("json-ld", () => hiringOrganization(`<script type="application/ld+json">`.repeat(MB / 35)));
  });

  it("reads ordinary pages as before", () => {
    const posting = { "@type": "JobPosting", title: "Analyst", hiringOrganization: { name: "Acme" } };
    assert.equal(hiringOrganization(`<script type="application/ld+json">${JSON.stringify({ "@graph": [posting] })}</script>`), "Acme");
  });
});

describe("from the fix review", () => {
  it("doesn't take a longer tag's closing tag for the element's own", () => {
    assert.deepEqual(
      [...elements(`<a href="/jobs/1">Graduate <abbr>IT</abbr> Analyst</a>`, "a")].map((e) => e.inner),
      ["Graduate <abbr>IT</abbr> Analyst"],
    );
  });

  it("reads an element whose opening tag is long", () => {
    const open = `<a href="/jobs/2" data-state="${"x".repeat(20_000)}">`;
    assert.deepEqual(
      [...elements(`${open}Analyst</a>`, "a")].map((e) => [e.open, e.inner]),
      [[open, "Analyst"]],
    );
  });
});
