import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PoliteResult } from "../politeFetch.js";
import { isEmployerHost, looksLikeAdPage, readAd, verifyAd, withoutPlace } from "../verifyAd.js";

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

  it("accepts an ad on a job site the employer links to only when the ad names the employer", async () => {
    const shared = new Set([...hosts, "careers.pageuppeople.com"]);
    const ad = (body: string) =>
      `<html><head><title>Graduate Data Analyst</title></head><body><h1>Graduate Data Analyst</h1>${body}<a href="/apply">Apply now</a></body></html>`;
    const url = "https://careers.pageuppeople.com/513/cw/en/job/1/graduate-data-analyst";
    assert.ok((await verifyAd(url, role, shared, page(ad("<p>Join Acme's data team in Sydney.</p>")))).ok);
    assert.equal((await verifyAd(url, role, shared, page(ad("<p>Join Other Corp in Sydney.</p>")))).ok, false);
    assert.equal(
      (await verifyAd(url, role, shared, page(posting({ hiringOrganization: { name: "Other Corp" } })))).ok,
      false,
      "another employer's ad on the job site",
    );
    // The employer's own site needs no such mention.
    assert.ok((await verifyAd("https://www.acme.com.au/careers/1", role, hosts, page(ad("<p>Join our data team.</p>")))).ok);
  });

  it("reads an ad drawn by JavaScript as the browser draws it, and only then", async () => {
    const shell = `<html><head><title>Careers</title></head><body><noscript>JavaScript is disabled</noscript><div id="app"></div></body></html>`;
    const rendered: string[] = [];
    const render = async (u: string) => (
      rendered.push(u),
      { ok: true as const, status: 200, url: u, text: posting(), contentType: "text/html" }
    );
    const res = await verifyAd("https://www.acme.com.au/careers/123", role, hosts, page(shell), render);
    assert.ok(res.ok);
    assert.deepEqual(rendered, ["https://www.acme.com.au/careers/123"]);

    rendered.length = 0;
    assert.ok((await verifyAd("https://www.acme.com.au/careers/123", role, hosts, page(posting()), render)).ok);
    assert.deepEqual(rendered, [], "a page with its ad in it isn't rendered");
    const failing = async () => ({ ok: false as const, reason: "robots.txt disallows", transient: false });
    assert.equal((await verifyAd("https://www.acme.com.au/careers/123", role, hosts, page(shell), failing)).ok, false);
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

  it("accepts the employer's ad abroad for a role the list places at that place", async () => {
    const diemen = posting({
      jobLocation: { address: { addressLocality: "Diemen", addressRegion: "North Holland", addressCountry: "NL" } },
    });
    const listedThere = { ...role, location: "Diemen", city: null, state: null, placeKnown: false };
    assert.equal((await verifyAd("https://www.acme.com.au/1", listedThere, hosts, page(diemen))).ok, true);
    const elsewhere = { ...listedThere, location: "Vienna" };
    assert.equal((await verifyAd("https://www.acme.com.au/1", elsewhere, hosts, page(diemen))).ok, false);
  });

  it("rejects a page that isn't a job ad, however close its heading", async () => {
    const services =
      "<html><head><title>Graduate Data Analyst</title></head><body><h1>Graduate Data Analyst</h1><a href='/contact'>Contact us</a></body></html>";
    const res = await verifyAd("https://www.acme.com.au/services/data-analyst", role, hosts, page(services));
    assert.equal(res.ok, false);
    const ad = "<html><body><h1>Graduate Data Analyst</h1><a class='btn' href='/apply/123'>Apply now</a></body></html>";
    assert.equal((await verifyAd("https://www.acme.com.au/careers/job/123", role, hosts, page(ad))).ok, true);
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

  it("reads a JobPosting given as microdata, as SuccessFactors' career sites give theirs", () => {
    const html = `<html><head><title>Site Services Technician Job Details | Talison Lithium</title></head><body>
      <div itemscope itemtype="http://schema.org/JobPosting">
        <h1><span itemprop="title">Site Services Technician</span></h1>
        <span itemprop="jobLocation" itemscope itemtype="http://schema.org/Place"><span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">
          <meta itemprop="addressLocality" content="Greenbushes"><meta itemprop="addressRegion" content="Gree"><meta itemprop="addressCountry" content="Au"></span></span>
        <meta itemprop="datePosted" content="Mon Nov 30 00:00:00 UTC 2026"><meta itemprop="hiringOrganization" content="Talison Lithium Pty Ltd">
        <span itemprop="description"><p>Join our <b>site services</b> team.</p></span>
      </div></body></html>`;
    const ad = readAd(html, "https://jobs.talisonlithium.com/job/Greenbushes-Site-Services-Technician-Gree/1371037466/")!;
    assert.equal(ad.title, "Site Services Technician");
    assert.equal(ad.employer, "Talison Lithium Pty Ltd");
    assert.equal(ad.inAustralia, true);
    assert.equal(ad.location, "Greenbushes, Gree, Au");
    assert.equal(ad.description, "<p>Join our <b>site services</b> team.</p>");
    assert.equal(ad.datePosted, "Mon Nov 30 00:00:00 UTC 2026");
  });

  it("takes the heading for the title when the microdata has none, and matches a list title wrapped in the ad's place", async () => {
    const html = `<html><head><title>Administration Assistant Job Details | Goodstart Early Learning</title></head><body>
      <div class="jobDisplayShell" itemscope="itemscope" itemtype="http://schema.org/JobPosting"><span itemprop="jobLocation" itemscope itemtype="http://schema.org/Place">
        <span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress"><meta itemprop="addressLocality" content="DAVOREN PARK, ADELAIDE">
        <meta itemprop="addressRegion" content="SA"><meta itemprop="postalCode" content="5113"><meta itemprop="addressCountry" content="AU"></span></span>
        <meta itemprop="hiringOrganization" content="Goodstart Early Learning"><a class="apply" href="/talentcommunity/apply/1371169066/">Apply now</a></div></body></html>`;
    const url = "https://careers.goodstart.org.au/job/DAVOREN-PARK%2C-ADELAIDE-Administration-Assistant-SA-5113/1371169066/";
    const listed = {
      company: "Goodstart Early Learning Ltd",
      title: "Davoren Park, Adelaide Administration Assistant Sa 5113",
      city: "Adelaide",
      state: "South Australia",
      placeKnown: true,
    };
    const res = await verifyAd(url, listed, new Set(["goodstart.org.au"]), page(html), null);
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal(res.ad.title, "Administration Assistant");
    assert.equal(res.ad.employer, "Goodstart Early Learning");
    assert.equal(res.ad.location, "DAVOREN PARK, ADELAIDE, SA, 5113, AU");
    assert.equal(res.ad.score, 1);
  });

  it("drops only the place words at either end of a title", () => {
    assert.equal(
      withoutPlace("Davoren Park, Adelaide Administration Assistant Sa 5113", "DAVOREN PARK, ADELAIDE, SA, 5113, AU"),
      "administration assistant",
    );
    assert.equal(withoutPlace("Sydney Water Graduate", "Parramatta, NSW"), "Sydney Water Graduate");
    assert.equal(withoutPlace("Sydney", "Sydney, NSW"), "Sydney");
  });

  it("reads a Dayforce ad from the job data its page carries, and takes it as the employer's when the client is", async () => {
    const next = {
      props: {
        pageProps: {
          dehydratedState: {
            queries: [
              { state: { data: { clientNamespace: "venuesnsw", candidateCorrespondenceClientName: "Venues NSW" } } },
              { state: { data: { jobTitle: "Security Systems Technician" } } },
            ],
          },
          jobData: {
            jobPostingId: 2496,
            jobTitle: "Security Systems Technician",
            postingStartTimestampUTC: "2026-11-27T05:00:00+00:00",
            jobPostingContent: {
              jobDescriptionHeader: "<div>About Venues NSW.</div>",
              jobDescription: "<p>About the role.</p>",
              jobDescriptionFooter: null,
            },
            postingLocations: [{ cityName: "Moore Park", stateCode: "NSW", isoCountryCode: "AU" }],
          },
        },
      },
    };
    const html = `<html><head><title>Job details | Dayforce Jobs</title></head><body><div id="__next"></div>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script></body></html>`;
    const url = "https://jobs.dayforcehcm.com/en-AU/venuesnsw/CANDIDATEPORTAL/jobs/2496";
    const listed = {
      company: "Venues NSW",
      title: "Security Systems Technician",
      city: "Sydney",
      state: "New South Wales",
      placeKnown: true,
    };
    const res = await verifyAd(url, listed, new Set(["venuesnsw.com", "jobs.dayforcehcm.com"]), page(html), null);
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal(res.ad.title, "Security Systems Technician");
    assert.equal(res.ad.employer, "Venues NSW");
    assert.equal(res.ad.location, "Moore Park, NSW, AU");
    assert.equal(res.ad.description, "<div>About Venues NSW.</div>\n<p>About the role.</p>");
    const other = await verifyAd(url, { ...listed, company: "Opal HealthCare" }, new Set(["jobs.dayforcehcm.com"]), page(html), null);
    assert.equal(other.ok, false, "another client's ad on Dayforce");
  });

  it("reads a place it doesn't know as unknown, not abroad", () => {
    const at = (address: Record<string, string>) =>
      readAd(posting({ jobLocation: { "@type": "Place", address } }), "https://x.com")!.inAustralia;
    assert.equal(at({ addressLocality: "Mentone" }), null);
    assert.equal(at({ addressLocality: "Kirrawee", addressRegion: "NSW", addressCountry: "AU" }), true);
    assert.equal(at({ addressLocality: "Muscat", addressCountry: "Oman" }), false);
  });

  it("takes the part of the page's title closest to the role it's looking for", () => {
    const html = "<title>Compnow ELMO - Administration - Career - View Job - IT Support Technician</title><h1>Compnow</h1>";
    assert.equal(readAd(html, "https://x.com", "IT Support Technician")!.title, "IT Support Technician");
    assert.equal(readAd(html, "https://x.com")!.title, "Compnow");
  });

  it("keeps the ad's description but cleans every other field", () => {
    const ad = readAd(posting({ title: "<b>Graduate</b> Data Analyst &amp; 🎓" }), "https://x.com")!;
    assert.equal(ad.title, "Graduate Data Analyst &");
    assert.equal(ad.description, "<p>Join our data team.</p>");
  });
});

describe("looksLikeAdPage", () => {
  it("takes an Apply button drawn by a custom element", () => {
    const html = `<rpl-button el="a" label="Apply now" :href="/vpsc-dialog/apply_job/0/vpsc_job/22937"></rpl-button>`;
    assert.equal(looksLikeAdPage(html, "https://www.careers.vic.gov.au/job/enrolled-nurse-22937"), true);
    assert.equal(looksLikeAdPage(`<my-card label="Our services">`, "https://www.careers.vic.gov.au/job/enrolled-nurse-22937"), false);
  });

  it("needs a job path and an Apply action", () => {
    const apply = "<button>Apply for this job</button>";
    assert.equal(looksLikeAdPage(apply, "https://acme.com/jobs/graduate-analyst"), true);
    assert.equal(looksLikeAdPage(apply, "https://acme.com/en/careers/123"), true);
    assert.equal(looksLikeAdPage(apply, "https://acme.com/view?jobId=42"), true);
    assert.equal(looksLikeAdPage(apply, "https://acme.com/service/field-service"), false);
    assert.equal(looksLikeAdPage("<p>Our jobs</p>", "https://acme.com/jobs/graduate-analyst"), false);
    assert.equal(looksLikeAdPage("<a>Applying tips</a>", "https://acme.com/jobs/x"), false);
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
