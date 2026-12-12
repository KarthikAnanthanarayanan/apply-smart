import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../index.js";
import { acceptName, cleanName, hiringOrganization, pageName } from "../shared/names.js";
import { settings } from "../../../shared/env.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.boardPageIntervalMs;
before(() => (settings.boardPageIntervalMs = 0));
after(() => (settings.boardPageIntervalMs = pageInterval));
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
const jsonLd = (posting: unknown) => `<script type="application/ld+json">${JSON.stringify(posting)}</script>`;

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

const sydneyGreenhouseJob = (extra: Record<string, unknown> = {}) => ({
  id: 1,
  title: "Nurse",
  location: { name: "Sydney, Australia" },
  absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
  ...extra,
});

describe("greenhouse company name", () => {
  it("is the company_name its jobs give, with no more requests", async () => {
    const requested = serve([[/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob({ company_name: "Bellroy" })] })]]);
    const res = await fetchJobs("greenhouse", "bellroy");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bellroy");
    assert.equal(requested.length, 1);
  });

  it("isn't read by the nightly sync, which keeps the name discovery gave: no more requests", async () => {
    const requested = serve([
      [/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob()] })],
      [/\/v1\/boards\/acme$/, () => json({ name: "Acme Robotics", content: "" })],
    ]);
    const res = await fetchJobs("greenhouse", "acme", new Set());
    assert.ok(res.ok);
    assert.equal(res.companyName, undefined);
    assert.equal(requested.length, 1);
  });

  it("is the board's info name, then its hosted page's title, when its jobs give none", async () => {
    serve([
      [/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob()] })],
      [/\/v1\/boards\/acme$/, () => json({ name: "Acme Robotics", content: "" })],
    ]);
    let res = await fetchJobs("greenhouse", "acme");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Acme Robotics");

    serve([
      [/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob()] })],
      [/job-boards\.greenhouse\.io\/acme$/, () => html("<title>Jobs at Acme Robotics</title>")],
    ]);
    res = await fetchJobs("greenhouse", "acme");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Acme Robotics");
  });

  it("is the words of a label-named board's own text that spell its id", async () => {
    // Cloudbeds' "Third-Party Job Posts" board; its jobs introduce the company.
    serve([
      [
        /\/jobs\?content=true$/,
        () =>
          json({
            jobs: [
              sydneyGreenhouseJob({
                company_name: "Third-Party Job Posts",
                content: "&lt;p&gt;At &lt;a href=&quot;https://www.cloudbeds.com/&quot;&gt;Cloudbeds&lt;/a&gt;, we build&lt;/p&gt;",
              }),
            ],
          }),
      ],
      [/\/v1\/boards\//, () => json({ name: "Third-Party Job Posts" })],
      [/job-boards\.greenhouse\.io/, () => html("<title>Jobs at Third-Party Job Posts</title>")],
    ]);
    const res = await fetchJobs("greenhouse", "cloudbedsthirdpartyboard");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Cloudbeds");
  });

  it("gives no name, and still the jobs, when nothing names the company", async () => {
    serve([[/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob({ company_name: "Referral Board" })] })]]);
    const res = await fetchJobs("greenhouse", "referralsuseonly");
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 1);
    assert.equal(res.companyName, undefined);
  });

  it("doesn't ask for the name of a board with no Australian job", async () => {
    const requested = serve([[/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob({ location: { name: "London, UK" } })] })]]);
    const res = await fetchJobs("greenhouse", "acme");
    assert.ok(res.ok);
    assert.equal(res.companyName, undefined);
    assert.equal(requested.length, 1);
  });
});

const ashbyBoard = () =>
  json({
    jobs: [{ id: "a", title: "Engineer", location: "Sydney, Australia", jobUrl: "https://jobs.ashbyhq.com/lorikeet/a" }],
  });

describe("ashby company name", () => {
  it("is the hiring organisation on a job's page, with its logo", async () => {
    serve([
      [/posting-api\/job-board\/lorikeet$/, ashbyBoard],
      [
        /jobs\.ashbyhq\.com\/lorikeet\/a$/,
        () => html(jsonLd({ "@type": "JobPosting", hiringOrganization: { name: "Lorikeet", logo: "/logo.png" } })),
      ],
    ]);
    const res = await fetchJobs("ashby", "lorikeet");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Lorikeet");
    assert.equal(res.logoUrl, "https://jobs.ashbyhq.com/logo.png");
  });

  it("then the hosted board's organisation", async () => {
    let sent: unknown;
    serve([
      [/posting-api\/job-board\/lorikeet$/, ashbyBoard],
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
});

const leverPostings = () =>
  json([
    { id: "1", text: "NOC Engineer", country: "AU", categories: { location: "Sydney" }, hostedUrl: "https://jobs.lever.co/megaport/1" },
  ]);

describe("lever company name", () => {
  it("is the hiring organisation on a job's page, then the board page's title", async () => {
    serve([
      [/api\.lever\.co/, leverPostings],
      [/jobs\.lever\.co\/megaport\/1$/, () => html(jsonLd({ "@type": "JobPosting", hiringOrganization: { name: "Megaport" } }))],
    ]);
    let res = await fetchJobs("lever", "megaport");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Megaport");

    serve([
      [/api\.lever\.co/, leverPostings],
      [/jobs\.lever\.co\/megaport$/, () => html('<title>Megaport</title><meta property="og:title" content="Megaport jobs" />')],
    ]);
    res = await fetchJobs("lever", "megaport");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Megaport");
  });
});

describe("teamtailor company name", () => {
  const item = { id: "c70", title: "Lead", _jobposting: { jobLocation: { address: { addressLocality: "Sydney", addressCountry: "AU" } } } };

  it("is the hiring organisation in the feed's JobPosting, then the feed's title, with no more requests", async () => {
    const hiring = { ...item, _jobposting: { ...item._jobposting, hiringOrganization: { "@type": "Organization", name: "Bluprintx" } } };
    const requested = serve([[/jobs\.json$/, () => json({ title: "Bluprintx Jobs", items: [hiring] })]]);
    let res = await fetchJobs("teamtailor", "bluprintx");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bluprintx");
    assert.equal(requested.length, 1);

    serve([[/jobs\.json$/, () => json({ title: "Bluprintx", items: [item] })]]);
    res = await fetchJobs("teamtailor", "bluprintx");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bluprintx");
  });
});

describe("workable company name", () => {
  const job = { shortcode: "E6B", title: "Panelist", city: "Sydney", country: "Australia" };

  it("is the account's name, then its careers page's title", async () => {
    serve([[/widget\/accounts\/afg/, () => json({ name: "ApexFocusGroup", jobs: [job] })]]);
    let res = await fetchJobs("workable", "afg");
    assert.ok(res.ok);
    assert.equal(res.companyName, "ApexFocusGroup");

    serve([
      [/widget\/accounts\/afg/, () => json({ name: "Careers", jobs: [job] })],
      [/apply\.workable\.com\/afg\/$/, () => html("<title>ApexFocusGroup - Current Openings</title>")],
    ]);
    res = await fetchJobs("workable", "afg");
    assert.ok(res.ok);
    assert.equal(res.companyName, "ApexFocusGroup");
  });
});

const bamboohrList = () =>
  json({
    result: [
      {
        id: "109",
        jobOpeningName: "Coach",
        location: { city: "Sydney", state: "New South Wales" },
        atsLocation: { country: "Australia" },
      },
    ],
  });

describe("bamboohr company name", () => {
  it("is the careers company info, then the careers page's og:site_name", async () => {
    serve([
      [/careers\/list$/, bamboohrList],
      [/careers\/company-info$/, () => json({ meta: [], result: { name: "Hapana", id: "618965" } })],
    ]);
    let res = await fetchJobs("bamboohr", "hapana");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Hapana");

    serve([
      [/careers\/list$/, bamboohrList],
      [
        /hapana\.bamboohr\.com\/careers$/,
        () => html('<meta property="og:title" content="Current Openings"><meta property="og:site_name" content="Hapana">'),
      ],
    ]);
    res = await fetchJobs("bamboohr", "hapana");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Hapana");
  });
});

describe("workday company name", () => {
  it("reads the site's page for its name", async () => {
    serve([
      [
        /\/jobs$/,
        () =>
          json({
            total: 1,
            facets: [],
            jobPostings: [{ title: "Scientist", externalPath: "/job/Sydney/Scientist_1", locationsText: "Sydney, Australia" }],
          }),
      ],
      [/abbottcareers$/, () => html('<meta property="og:site_name" content="Abbott"/>')],
    ]);
    const res = await fetchJobs("workday", "abbott.wd5/abbottcareers");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Abbott");
  });
});

describe("acceptName", () => {
  it("rejects site labels, Workday ids and codes", () => {
    for (const label of [
      "Careers",
      "External",
      "Search",
      "EXT",
      "Corporate",
      "Lateral",
      "page title",
      "Early Careers",
      "Apply With Us!",
      "Third-Party Job Posts",
      "Referral Board",
      "Teneo external feed for LinkedIn",
      "WVI - Not yet known",
      "acme.wd3/External",
      "AU002",
      "1000",
    ])
      assert.equal(acceptName(label), null, label);
  });

  it("keeps the employer's own abbreviations and names with digits", () => {
    for (const name of ["UoM", "AIG", "3M", "1Password", "nbn", "Law360"]) assert.equal(acceptName(name), name);
  });

  it("drops a trailing region label and makes underscores spaces", () => {
    assert.equal(acceptName("STACK Infrastructure APAC"), "STACK Infrastructure");
    assert.equal(acceptName("SpaceX_Global"), "SpaceX");
  });

  it("drops what a careers page's title adds", () => {
    assert.equal(acceptName("Kaseya Careers"), "Kaseya");
    assert.equal(acceptName("Rubrik Job Board"), "Rubrik");
    assert.equal(acceptName("Careers at Eucalyptus"), "Eucalyptus");
  });
});

describe("acceptName on a page title", () => {
  it("drops careers words and the board's name", () => {
    assert.equal(acceptName("Careers at Habitat"), "Habitat");
    assert.equal(acceptName("Lorikeet Jobs"), "Lorikeet");
    assert.equal(acceptName("Acme | Workday"), "Acme");
    assert.equal(acceptName("ApexFocusGroup - Current Openings"), "ApexFocusGroup");
    assert.equal(acceptName("Join the ALS Team!"), "ALS");
    assert.equal(acceptName("Jobs bei 1KOMMA5°"), "1KOMMA5°");
    assert.equal(acceptName("Trabajos en Aciturri Aeroengines"), "Aciturri Aeroengines");
    assert.equal(acceptName("Vacatures bij Acme"), "Acme");
    assert.equal(acceptName("Jobs bei"), null);
  });
});

describe("pageName", () => {
  it("takes og:site_name, then og:title, then <title>, skipping labels", () => {
    assert.equal(pageName('<meta property="og:site_name" content="Hapana"><title>BambooHR</title>'), "Hapana");
    assert.equal(pageName('<meta property="og:title" content="Careers"><title>Jobs at Bellroy</title>'), "Bellroy");
    assert.equal(pageName("<title>Careers</title>"), null);
  });
});

describe("hiringOrganization", () => {
  it("reads a JobPosting's hiring organisation, alone, in a list or in a @graph", () => {
    assert.equal(hiringOrganization(jsonLd({ hiringOrganization: { name: "Lorikeet" } })), "Lorikeet");
    assert.equal(hiringOrganization(jsonLd([{ "@type": "WebSite" }, { hiringOrganization: "Megaport" }])), "Megaport");
    assert.equal(hiringOrganization(jsonLd({ "@graph": [{ hiringOrganization: { name: "Xero" } }] })), "Xero");
    assert.equal(hiringOrganization('<script type="application/ld+json">{not json</script>'), null);
  });
});

describe("cleanName", () => {
  it("decodes entities, drops invisible characters and a legal form, and keeps the name to one trimmed line", () => {
    assert.equal(cleanName("  Johnson &amp; Johnson\n "), "Johnson & Johnson");
    assert.equal(cleanName("Levi Strauss &amp;amp; Co."), "Levi Strauss & Co.");
    assert.equal(cleanName("‎ConnectWise"), "ConnectWise");
    assert.equal(cleanName("aam2core Holding AG"), "aam2core Holding");
    assert.equal(cleanName("3devo B.V."), "3devo");
    assert.equal(cleanName("Zalando SE"), "Zalando");
    assert.equal(cleanName("Acme GmbH & Co. KG"), "Acme");
    assert.equal(cleanName("BankSA"), "BankSA");
    assert.equal(cleanName("Bank SA"), "Bank SA");
    assert.equal(cleanName("Wiz, Inc."), "Wiz");
    assert.equal(cleanName("Zip Co Limited"), "Zip Co");
    assert.equal(cleanName("Zhejiang Dingli Machinery Co.,ltd"), "Zhejiang Dingli Machinery");
    assert.equal(cleanName("   "), null);
    assert.equal(cleanName(42), null);
  });
});
