import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../index.js";
import { knownBoard } from "../shared/http.js";
import { acceptName, cleanName, hiringOrganization, pageName, withoutPageAffixes } from "../shared/names.js";
import { nameMatchingBoard, workdayCompanyName } from "../workday.js";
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
    assert.equal(res.companyNameSource, "board");
    assert.equal(requested.length, 1);
  });

  it("isn't asked for when the sync keeps the name it has: no more requests", async () => {
    const requested = serve([
      [/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob()] })],
      [/\/v1\/boards\/acme$/, () => json({ name: "Acme Robotics", content: "" })],
    ]);
    const res = await knownBoard.run({ jobIds: new Set(), wantsName: false }, () => fetchJobs("greenhouse", "acme"));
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
    assert.equal(res.companyNameSource, "page");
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

describe("ashby company name", () => {
  const board = () =>
    json({
      jobs: [{ id: "a", title: "Engineer", location: "Sydney, Australia", jobUrl: "https://jobs.ashbyhq.com/lorikeet/a" }],
    });

  it("is the hiring organisation on a job's page", async () => {
    serve([
      [/posting-api\/job-board\/lorikeet$/, board],
      [
        /jobs\.ashbyhq\.com\/lorikeet\/a$/,
        () => html(jsonLd({ "@type": "JobPosting", hiringOrganization: { "@type": "Organization", name: "Lorikeet" } })),
      ],
    ]);
    const res = await fetchJobs("ashby", "lorikeet");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Lorikeet");
    assert.equal(res.companyNameSource, "hiring organisation");
  });

  it("then the hosted board's organisation", async () => {
    let sent: unknown;
    serve([
      [/posting-api\/job-board\/lorikeet$/, board],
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
    assert.equal(res.companyNameSource, "board");
    assert.deepEqual(sent, { organizationHostedJobsPageName: "lorikeet", searchContext: "JobBoard" });
  });
});

describe("lever company name", () => {
  const postings = () =>
    json([
      { id: "1", text: "NOC Engineer", country: "AU", categories: { location: "Sydney" }, hostedUrl: "https://jobs.lever.co/megaport/1" },
    ]);

  it("is the hiring organisation on a job's page, then the board page's title", async () => {
    serve([
      [/api\.lever\.co/, postings],
      [/jobs\.lever\.co\/megaport\/1$/, () => html(jsonLd({ "@type": "JobPosting", hiringOrganization: { name: "Megaport" } }))],
    ]);
    let res = await fetchJobs("lever", "megaport");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Megaport");
    assert.equal(res.companyNameSource, "hiring organisation");

    serve([
      [/api\.lever\.co/, postings],
      [/jobs\.lever\.co\/megaport$/, () => html('<title>Megaport</title><meta property="og:title" content="Megaport jobs" />')],
    ]);
    res = await fetchJobs("lever", "megaport");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Megaport");
    assert.equal(res.companyNameSource, "page");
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
    assert.equal(res.companyNameSource, "hiring organisation");
    assert.equal(requested.length, 1);

    serve([[/jobs\.json$/, () => json({ title: "Bluprintx", items: [item] })]]);
    res = await fetchJobs("teamtailor", "bluprintx");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bluprintx");
    assert.equal(res.companyNameSource, "board");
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
    assert.equal(res.companyNameSource, "page");
  });
});

describe("bamboohr company name", () => {
  const list = () =>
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

  it("is the careers company info, then the careers page's og:site_name", async () => {
    serve([
      [/careers\/list$/, list],
      [/careers\/company-info$/, () => json({ meta: [], result: { name: "Hapana", id: "618965" } })],
    ]);
    let res = await fetchJobs("bamboohr", "hapana");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Hapana");

    serve([
      [/careers\/list$/, list],
      [
        /hapana\.bamboohr\.com\/careers$/,
        () => html('<meta property="og:title" content="Current Openings"><meta property="og:site_name" content="Hapana">'),
      ],
    ]);
    res = await fetchJobs("bamboohr", "hapana");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Hapana");
    assert.equal(res.companyNameSource, "page");
  });
});

describe("workday company name", () => {
  it("fetches a job's page for its hiring organisation and the site's page to confirm it", async () => {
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
      [/abbottcareers\/job\/Sydney\/Scientist_1$/, () => html(jsonLd({ hiringOrganization: { name: "1225 Abbott Australasia Pty Ltd" } }))],
      [/abbottcareers$/, () => html('<meta property="og:description" content="Abbott is about the power of health."/>')],
    ]);
    const res = await fetchJobs("workday", "abbott.wd5/abbottcareers");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Abbott");
    assert.equal(res.companyNameSource, "hiring organisation");
  });

  const name = (hiring: string | null, texts: (string | null)[], host: string, site: string) =>
    workdayCompanyName(hiring, texts, host, site)?.name ?? null;

  it("keeps the hiring organisation's words that the site's page uses or that spell the board", () => {
    assert.equal(name("Australia: Mastercard Asia/Pacific (Australia) Pty Ltd", [], "mastercard", "CorporateCareers"), "Mastercard");
    assert.equal(
      name("0000050573 Royal Bank of Canada, Sydney branch", ["Royal Bank of Canada is a global bank"], "rbc", "RBCGLOBAL1"),
      "Royal Bank of Canada",
    );
    assert.equal(
      name("7515-Johnson & Johnson Medical Pty Ltd Legal Entity", ["At Johnson &amp;amp; Johnson, we believe"], "jj", "JJ"),
      "Johnson & Johnson",
    );
    assert.equal(name("Commonwealth Bank of Australia", [], "cba", "Private_Ad"), "Commonwealth Bank of Australia");
  });

  it("prefers a fuller name on the page that contains or expands the hiring organisation's", () => {
    assert.equal(name("Estia Investments Pty Ltd", ["Careers at Estia Health"], "estiahealth", "Estia_Health_Careers"), "Estia Health");
    assert.equal(name("04 MS Australia Ltd", ["Careers", "At Morgan Stanley, we advise"], "ms", "External"), "Morgan Stanley");
  });

  it("rejects a hiring organisation the board doesn't confirm, for the page's spelling of the board", () => {
    assert.equal(name("Default Company for Australia", ["At Bank of America"], "ghr", "lateral-apac"), null);
    assert.equal(name("BPT The Birdanco Practice Trust", ["At RSM, we believe"], "rsmaus", "RSMCareers"), "RSM");
    assert.equal(name("Spamil", ["Join Us", "Welcome to Sparke Helmore"], "sparke", "SHL"), "Sparke");
  });

  it("matches what a site id runs together, the start of the host and a company's initials", () => {
    assert.equal(name(null, [null, "Levi Strauss &amp;amp; Co. Careers"], "levistraussandco", "External"), "Levi Strauss & Co");
    assert.equal(name("00604 Citigroup Pty Limited", [], "citi", "2"), "Citigroup");
    assert.equal(name("5002 WME Asia Pacific Pty Ltd", [], "wmeimg", "PRIVATE"), "WME");
    assert.equal(
      name(null, [null, null, null, "Our purpose at Kohl&#39;s is to take care of families"], "kohls", "kohlscareers"),
      "Kohl's",
    );
    assert.equal(name(null, [null, null, null, "RTX is an aerospace and defense company"], "globalhr", "REC_RTX_Ext_Gateway"), "RTX");
    assert.equal(name(null, [null, null, null, "At BDO we are always looking ahead"], "bdoau", "BDOEarlyCareers"), "BDO");
    assert.equal(
      name(null, [null, null, null, "We are Universal Music Group, the world's leading music company"], "umusic", "UMGAPAC"),
      "Universal Music Group",
    );
    assert.equal(name(null, [null, null, null, "VF Corporation habille les consommateurs"], "vfc", "vfc_careers"), "VF Corporation");
    assert.equal(name("Fortuity Pty. Ltd.", [null, "WW Careers"], "ww", "careers"), "WW");
    assert.equal(name(null, [null, "Careers at dentsu"], "dentsuaegis", "DAN_GLOBAL"), "dentsu");
  });

  it("confirms by the page only a run from the organisation's first naming word, written the same way there", () => {
    assert.equal(
      name("Maersk Logistics & Services Australia Pty Ltd", ["Maersk Logistics careers"], "maersk", "Maersk_Careers"),
      "Maersk Logistics",
    );
    assert.equal(name("Maersk Logistics Australia Pty Ltd", ["Join Logistics"], "xyz", "Careers"), null);
    assert.equal(name("Arxada Protect Pty Ltd", ["Innovative solutions that protect our world"], "lsi", "Careers"), null);
    assert.equal(
      name("Travel and Leisure Australia Pty Ltd", ["Travel + Leisure Co. is the world's leading"], "wynd", "External"),
      "Travel and Leisure",
    );
    assert.equal(
      name("Fisher & Paykel Australia Pty Ltd", ["Fisher &amp;amp; Paykel Australia has been designing"], "haier", "Careers"),
      "Fisher & Paykel",
    );
    assert.equal(
      name("Estate Master Pty Limited", ["the most influential Commercial Real Estate firms"], "altusgroup", "AltusGroup"),
      null,
    );
    assert.equal(name("7-Eleven Stores Pty Ltd", [], "7eleven", "7elevenv2"), "7-Eleven");
    assert.equal(
      name("University of Sydney", ["University of Sydney Career Site"], "usyd", "USYD_EXTERNAL_CAREER_SITE"),
      "University of Sydney",
    );
    assert.equal(name("SOTIAUS Pty Ltd", [], "soti", "Careers"), null);
    assert.equal(name("CARLYLE INVESTMENT MANAGEMENT", ["Carlyle is a global investment firm"], "carlyle", "Carlyle"), "Carlyle");
  });

  it("takes no lower-case word for a name, nor a site's slogan", () => {
    assert.equal(name(null, [null, null, null, "A new healthcare company with a rich history"], "healthcare", "Search"), null);
    assert.equal(name(null, ["Innovative solutions that protect our world"], "lsi", "Arxada_Careers"), null);
    assert.equal(name(null, ["Wolters Kluwer", "Join us at Wolters Kluwer"], "wk", "External"), "Wolters Kluwer");
  });
});

describe("workday nameMatchingBoard", () => {
  it("takes the words that spell the host or the site id, in their own case", () => {
    assert.equal(nameMatchingBoard(["Shell Energy Operations Pty Ltd careers"], "shellenergy", "shellenergy-aus"), "Shell Energy");
    assert.equal(
      nameMatchingBoard(["Careers", null, "Welcome to Simpro! Together with AroFlo"], "simpro", "Simpro_External_Careers"),
      "Simpro",
    );
    assert.equal(nameMatchingBoard(["Careers at Kraft Heinz", "Heinz"], "heinz", "KraftHeinz_Careers"), "Kraft Heinz");
    assert.equal(nameMatchingBoard(["Better Together", "Mars careers"], "mars", "bettertogether"), "Mars");
    assert.equal(nameMatchingBoard(["Careers", "Jobs Portal"], "cc", "ChanelCareers"), null);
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

describe("withoutPageAffixes", () => {
  it("drops careers words and the board's name from a page title", () => {
    assert.equal(withoutPageAffixes("Careers at Habitat"), "Habitat");
    assert.equal(withoutPageAffixes("Lorikeet Jobs"), "Lorikeet");
    assert.equal(withoutPageAffixes("Acme | Workday"), "Acme");
    assert.equal(withoutPageAffixes("ApexFocusGroup - Current Openings"), "ApexFocusGroup");
    assert.equal(withoutPageAffixes("Join the ALS Team!"), "ALS");
    assert.equal(withoutPageAffixes("Jobs bei 1KOMMA5°"), "1KOMMA5°");
    assert.equal(withoutPageAffixes("Trabajos en Aciturri Aeroengines"), "Aciturri Aeroengines");
    assert.equal(withoutPageAffixes("Vacatures bij Acme"), "Acme");
    assert.equal(withoutPageAffixes("Jobs bei"), "");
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
