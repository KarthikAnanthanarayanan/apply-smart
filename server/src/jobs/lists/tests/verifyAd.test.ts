import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PoliteResult } from "../politeFetch.js";
import { isEmployerHost, readAd, verifyAd } from "../verifyAd.js";

const role = { company: "Acme Pty Ltd", title: "Graduate Data Analyst", city: "Sydney", state: "New South Wales", placeKnown: true };
const hosts = new Set(["acme.com.au"]);

function posting(fields: Record<string, unknown> = {}): string {
  const ld = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: "Graduate Data Analyst",
    hiringOrganization: { "@type": "Organization", name: "Acme" },
    description: "<p>Join our data team.</p>",
    datePosted: "2026-11-25",
    employmentType: "FULL_TIME",
    jobLocation: { "@type": "Place", address: { addressLocality: "Sydney", addressRegion: "NSW", addressCountry: "AU" } },
    ...fields,
  };
  return `<html><head><title>Graduate Data Analyst | Acme Careers</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><h1>Graduate Data Analyst</h1></body></html>`;
}

function page(html: string, url?: string): (u: string) => Promise<PoliteResult> {
  return async (u) => ({ ok: true, status: 200, url: url ?? u, text: html, contentType: "text/html" });
}

describe("verifyAd", () => {
  it("accepts the employer's live ad for the role, reading its JSON-LD", async () => {
    const res = await verifyAd("https://www.acme.com.au/careers/123", role, hosts, page(posting()));
    assert.ok(res.ok);
    assert.equal(res.ad.title, "Graduate Data Analyst");
    assert.equal(res.ad.employer, "Acme");
    assert.equal(res.ad.state, "New South Wales");
    assert.equal(res.ad.inAustralia, true);
    assert.equal(res.ad.score, 1);
  });

  it("never fetches a job board or the list's own site", async () => {
    let fetched = false;
    const get = async () => ((fetched = true), { ok: false as const, reason: "x", transient: false });
    for (const url of [
      "https://workopia.io/jobs/1",
      "https://www.seek.com.au/job/1",
      "https://au.linkedin.com/jobs/view/1",
      "https://github.com/x",
    ])
      assert.equal((await verifyAd(url, role, hosts, get)).ok, false);
    assert.equal(fetched, false);
  });

  it("rejects a redirect off the employer's site", async () => {
    const res = await verifyAd("https://www.acme.com.au/careers/123", role, hosts, page(posting(), "https://www.seek.com.au/job/9"));
    assert.equal(res.ok, false);
  });

  it("rejects a different role, logging its score", async () => {
    const res = await verifyAd("https://www.acme.com.au/careers/123", role, hosts, page(posting({ title: "Senior Marketing Manager" })));
    assert.equal(res.ok, false);
    assert.ok(!res.ok && res.score! < 0.75);
  });

  it("rejects another employer's ad on a site not tied to the employer", async () => {
    const res = await verifyAd(
      "https://recruiter.example/job/1",
      role,
      hosts,
      page(posting({ hiringOrganization: { name: "Other Corp" } })),
    );
    assert.equal(res.ok, false);
  });

  it("accepts the employer's ad on a site not tied to it when the ad names the employer", async () => {
    const res = await verifyAd(
      "https://acme.pageuppeople.com/job/1",
      role,
      hosts,
      page(posting({ hiringOrganization: { name: "ACME PTY LTD" } })),
    );
    assert.ok(res.ok);
  });

  it("rejects an ad outside Australia, and one in another state", async () => {
    const abroad = await verifyAd(
      "https://www.acme.com.au/1",
      role,
      hosts,
      page(posting({ jobLocation: { address: { addressLocality: "London", addressCountry: "GB" } } })),
    );
    assert.equal(abroad.ok, false);
    const perth = await verifyAd(
      "https://www.acme.com.au/1",
      role,
      hosts,
      page(posting({ jobLocation: { address: { addressLocality: "Perth", addressRegion: "WA", addressCountry: "AU" } } })),
    );
    assert.equal(perth.ok, false);
  });

  it("rejects an ad with no place for a role the list doesn't place in Australia", async () => {
    const res = await verifyAd(
      "https://www.acme.com.au/1",
      { ...role, city: null, state: null, placeKnown: false },
      hosts,
      page(posting({ jobLocation: undefined })),
    );
    assert.equal(res.ok, false);
  });

  it("marks a 404 gone and a timeout transient", async () => {
    const gone = await verifyAd("https://www.acme.com.au/1", role, hosts, async () => ({
      ok: false,
      status: 404,
      reason: "HTTP 404",
      transient: false,
    }));
    assert.ok(!gone.ok && gone.gone);
    const slow = await verifyAd("https://www.acme.com.au/1", role, hosts, async () => ({
      ok: false,
      reason: "timed out",
      transient: true,
    }));
    assert.ok(!slow.ok && slow.transient);
  });
});

describe("readAd", () => {
  it("falls back to the page's h1, then its title's first part, cleaned", () => {
    assert.equal(readAd("<h1>Grad <b>Analyst</b> 🎓</h1>", "https://x.com")!.title, "Grad Analyst");
    assert.equal(readAd("<title>Graduate Analyst | Careers at Acme</title>", "https://x.com")!.title, "Graduate Analyst");
    assert.equal(readAd("<p>nothing</p>", "https://x.com"), null);
  });

  it("keeps the ad's description but cleans every other field", () => {
    const ad = readAd(posting({ title: "<b>Graduate</b> Data Analyst &amp; 🎓" }), "https://x.com")!;
    assert.equal(ad.title, "Graduate Data Analyst &");
    assert.equal(ad.description, "<p>Join our data team.</p>");
  });
});

describe("isEmployerHost", () => {
  it("is false for job boards and the list, true for employers' sites and ATS hosts", () => {
    assert.equal(isEmployerHost("https://www.workopia.io/x"), false);
    assert.equal(isEmployerHost("https://au.indeed.com/x"), false);
    assert.equal(isEmployerHost("https://raw.githubusercontent.com/x"), false);
    assert.equal(isEmployerHost("https://www.seek.com.au./job/1"), false, "a trailing dot is the same host");
    assert.equal(isEmployerHost("https://careers.acme.com.au/x"), true);
    assert.equal(isEmployerHost("https://acme.wd3.myworkdayjobs.com/x"), true);
  });
});
