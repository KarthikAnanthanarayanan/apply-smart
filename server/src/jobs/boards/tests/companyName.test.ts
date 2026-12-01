import assert from "node:assert/strict";
import { afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../index.js";
import { cleanName, pacing } from "../shared/names.js";
import { nameMatchingBoard } from "../workday.js";

const realFetch = globalThis.fetch;
before(() => {
  pacing.wait = async () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });

// Serves each request by the first route whose pattern its URL matches, recording the URLs requested.
function serve(routes: [RegExp, (init?: RequestInit) => Response][]): string[] {
  const requested: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requested.push(String(url));
    const route = routes.find(([pattern]) => pattern.test(String(url)));
    return route ? route[1](init) : new Response("", { status: 404 });
  }) as typeof fetch;
  return requested;
}

describe("board company names", () => {
  it("greenhouse: from the board's info", async () => {
    serve([
      [/\/jobs\?content=true$/, () => json({ jobs: [{ id: 1, title: "Nurse", location: { name: "Sydney, Australia" } }] })],
      [/\/v1\/boards\/bellroy$/, () => json({ name: "Bellroy", content: "" })],
    ]);
    const res = await fetchJobs("greenhouse", "bellroy");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bellroy");
  });

  it("ashby: from the hosted board's organisation", async () => {
    let sent: unknown;
    serve([
      [
        /posting-api\/job-board\/lorikeet$/,
        () => json({ jobs: [{ id: "a", title: "Engineer", location: "Sydney, Australia HQ", isListed: true }] }),
      ],
      [
        /non-user-graphql/,
        (init) => {
          sent = JSON.parse(String(init!.body)).variables;
          return json({ data: { organization: { name: "Lorikeet" } } });
        },
      ],
    ]);
    const res = await fetchJobs("ashby", "lorikeet");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Lorikeet");
    assert.deepEqual(sent, { organizationHostedJobsPageName: "lorikeet", searchContext: "JobBoard" });
  });

  it("workable: from the account in the same response", async () => {
    const requested = serve([
      [
        /widget\/accounts\/afg/,
        () => json({ name: "ApexFocusGroup", description: null, jobs: [{ shortcode: "E6B", title: "Panelist", city: "Sydney", country: "Australia" }] }),
      ],
    ]);
    const res = await fetchJobs("workable", "afg");
    assert.ok(res.ok);
    assert.equal(res.companyName, "ApexFocusGroup");
    assert.equal(requested.length, 1);
  });

  it("teamtailor: from the feed's title", async () => {
    serve([
      [
        /bluprintx\.teamtailor\.com\/jobs\.json$/,
        () =>
          json({
            version: "https://jsonfeed.org/version/1.1",
            title: "Bluprintx",
            items: [{ id: "c70", title: "Lead", _jobposting: { jobLocation: { address: { addressLocality: "Sydney", addressCountry: "AU" } } } }],
          }),
      ],
    ]);
    const res = await fetchJobs("teamtailor", "bluprintx");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bluprintx");
  });

  it("lever: from the board page's title", async () => {
    serve([
      [/api\.lever\.co/, () => json([{ id: "1", text: "Nurse", country: "AU", categories: { location: "Sydney" } }])],
      [
        /jobs\.lever\.co\/megaport$/,
        () =>
          html(
            '<html><head><title>Megaport</title><meta name="twitter:title" content="Megaport"><meta property="og:title" content="Megaport jobs" /></head></html>',
          ),
      ],
    ]);
    const res = await fetchJobs("lever", "megaport");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Megaport");
  });

  it("bamboohr: from the careers company info", async () => {
    serve([
      [
        /careers\/list$/,
        () => json({ meta: { totalCount: 1 }, result: [{ id: "109", jobOpeningName: "Coach", location: { city: "Sydney", state: "New South Wales" }, atsLocation: { country: "Australia" } }] }),
      ],
      [/careers\/company-info$/, () => json({ meta: [], result: { name: "Hapana", id: "618965" } })],
    ]);
    const res = await fetchJobs("bamboohr", "hapana");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Hapana");
  });

  it("workday: the words of the site page that spell the host", async () => {
    serve([
      [
        /\/jobs$/,
        () => json({ total: 1, facets: [], jobPostings: [{ title: "Scientist", externalPath: "/job/Sydney/Scientist_1", locationsText: "Sydney, Australia" }] }),
      ],
      [
        /abbott\.wd5\.myworkdayjobs\.com\/abbottcareers$/,
        () =>
          html(
            '<head><title></title><meta property="og:description" content="Abbott is about the power of health. For more than 135 years, Abbott has been helping people"/></head>',
          ),
      ],
    ]);
    const res = await fetchJobs("workday", "abbott.wd5/abbottcareers");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Abbott");
  });

  it("gives no name, and still the jobs, when the name request fails", async () => {
    serve([[/\/jobs\?content=true$/, () => json({ jobs: [{ id: 1, title: "Nurse", location: { name: "Sydney, Australia" } }] })]]);
    const res = await fetchJobs("greenhouse", "acme");
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 1);
    assert.equal(res.companyName, undefined);
  });

  it("doesn't ask for the name of a board with no Australian job", async () => {
    const requested = serve([
      [/\/jobs\?content=true$/, () => json({ jobs: [{ id: 1, title: "Nurse", location: { name: "London, UK" } }] })],
      [/\/v1\/boards\/acme$/, () => json({ name: "Acme" })],
    ]);
    const res = await fetchJobs("greenhouse", "acme");
    assert.ok(res.ok);
    assert.equal(res.companyName, undefined);
    assert.equal(requested.length, 1);
  });
});

describe("workday nameMatchingBoard", () => {
  it("takes the words that spell the host or the site id, in their own case", () => {
    assert.equal(nameMatchingBoard(["Shell Energy Operations Pty Ltd careers"], "shellenergy", "shellenergy-aus"), "Shell Energy");
    assert.equal(nameMatchingBoard(["Careers", null, "Welcome to Simpro! Together with AroFlo"], "simpro", "Simpro_External_Careers"), "Simpro");
    assert.equal(nameMatchingBoard(["Careers at Estia Health"], "estiahealth2", "Estia_Health_Careers"), "Estia Health");
    assert.equal(nameMatchingBoard(["Join Abbott's team"], "abbott", "abbottcareers"), "Abbott");
    assert.equal(nameMatchingBoard(["Careers at Kraft Heinz", "Heinz"], "heinz", "KraftHeinz_Careers"), "Kraft Heinz");
    assert.equal(nameMatchingBoard(["Better Together", "Mars careers"], "mars", "bettertogether"), "Mars");
  });

  it("gives null when nothing spells the board", () => {
    assert.equal(nameMatchingBoard(["Careers", "Jobs Portal"], "cc", "ChanelCareers"), null);
    assert.equal(nameMatchingBoard(["AmerisourceBergen is now Cencora! Explore our careers."], "myhrabc", "Global"), null);
  });
});

describe("cleanName", () => {
  it("decodes entities and keeps the name to one trimmed line", () => {
    assert.equal(cleanName("  Johnson &amp; Johnson\n "), "Johnson & Johnson");
    assert.equal(cleanName("We&#39;re &#x41;"), "We're A");
    assert.equal(cleanName("Levi Strauss &amp;amp; Co."), "Levi Strauss & Co.");
    assert.equal(cleanName("\u200eConnectWise"), "ConnectWise");
    assert.equal(cleanName("Wiz, Inc."), "Wiz");
    assert.equal(cleanName("Zip Co Limited"), "Zip Co");
    assert.equal(cleanName("Acme Pty Ltd"), "Acme");
    assert.equal(cleanName("Inc"), "Inc");
    assert.equal(cleanName("   "), null);
    assert.equal(cleanName(42), null);
  });
});
