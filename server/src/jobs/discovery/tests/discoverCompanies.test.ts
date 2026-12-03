import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { boardIdsIn, isBusy, isPrivateBoard, readBlock, verifyCandidates } from "../discoverCompanies.js";
import { withHostLock } from "../../ingest/ingestJobs.js";

describe("isBusy", () => {
  it("retries Common Crawl's rate limiting and server errors, not other failures", () => {
    assert.equal(isBusy(429), true);
    assert.equal(isBusy(503), true);
    assert.equal(isBusy(500), true);
    assert.equal(isBusy(404), false);
    assert.equal(isBusy(416), false);
  });
});

describe("verifyCandidates", () => {
  const sydney = { ok: true as const, jobs: [{ country: "Australia" }] as never };
  const candidate = (id: string) => ({ job_board: "workable" as const, company_board_id: id });

  it("saves the board's own name, else the tidied board id", async () => {
    const { kept } = await verifyCandidates(
      [candidate("acme-co"), candidate("bellroy")],
      async (_board: string, id: string) => (id === "bellroy" ? { ...sydney, companyName: "Bellroy" } : sydney),
      0,
      0,
    );
    assert.deepEqual(kept.map((c) => c.name).sort(), ["Acme Co", "Bellroy"]);
  });

  it("flags a recruitment agency by the name it saves", async () => {
    const { kept } = await verifyCandidates(
      [candidate("bellroy"), candidate("pearl")],
      async (_board: string, id: string) => ({ ...sydney, companyName: id === "pearl" ? "Pearl Recruitment Group" : "Bellroy" }),
      0,
      0,
    );
    assert.deepEqual(kept.map((c) => [c.name, c.intermediary]).sort(), [
      ["Bellroy", false],
      ["Pearl Recruitment Group", true],
    ]);
  });

  it("tries boards that failed for a passing reason again, and skips the rest", async () => {
    const calls: string[] = [];
    const fetch = async (_board: string, id: string) => {
      calls.push(id);
      if (id === "gone") return { ok: false as const, reason: "board not found (404)", status: 404 };
      if (id === "busy" && calls.filter((c) => c === "busy").length === 1)
        return { ok: false as const, reason: "HTTP 429 Too Many Requests", status: 429 };
      if (id === "slow") return { ok: false as const, reason: "timed out after 15s" };
      return sydney;
    };
    const { kept, skipped } = await verifyCandidates(
      [candidate("busy"), candidate("gone"), candidate("slow"), candidate("fine")],
      fetch,
      0,
      0,
    );
    assert.deepEqual(kept.map((c) => c.company_board_id).sort(), ["busy", "fine"]);
    assert.equal(skipped, 2); // gone, and slow, which failed again
    assert.deepEqual(calls, ["busy", "gone", "slow", "fine", "busy", "slow"]);
  });

  it("waits for a sync already fetching from the same host", async () => {
    const events: string[] = [];
    let finishSync = () => {};
    const sync = withHostLock("workable", async () => {
      events.push("sync started");
      await new Promise<void>((resolve) => (finishSync = resolve));
      events.push("sync finished");
    });
    const verifying = verifyCandidates(
      [candidate("new-board")],
      async () => {
        events.push("discovery fetched");
        return sydney;
      },
      0,
      0,
    );
    await new Promise((resolve) => setImmediate(resolve));
    finishSync();
    await Promise.all([sync, verifying]);
    assert.deepEqual(events, ["sync started", "sync finished", "discovery fetched"]);
  });
});

describe("readBlock", () => {
  const block = { key: "com,lever,jobs)/", file: "cdx-00001.gz", offset: 0, length: 10 };
  const respond = (body: Buffer) => {
    globalThis.fetch = (async () => new Response(new Uint8Array(body), { status: 206 })) as typeof fetch;
  };
  const realFetch = globalThis.fetch;

  it("reads the urls under the prefix", async () => {
    respond(gzipSync('com,lever,jobs)/acme 2026 {"url": "https://jobs.lever.co/acme"}\norg,other)/x 2026 {"url": "x"}\n'));
    assert.deepEqual(await readBlock("CC-MAIN-2026-44", block, "com,lever,jobs)/"), ["https://jobs.lever.co/acme"]);
    globalThis.fetch = realFetch;
  });

  it("says a block that isn't valid gzip couldn't be read, instead of throwing", async () => {
    respond(Buffer.from("<html>Slow Down</html>"));
    assert.equal(await readBlock("CC-MAIN-2026-44", block, "com,lever,jobs)/"), null);
    respond(gzipSync("com,lever,jobs)/acme 2026 {}\n").subarray(0, 12)); // cut short
    assert.equal(await readBlock("CC-MAIN-2026-44", block, "com,lever,jobs)/"), null);
    globalThis.fetch = realFetch;
  });
});

describe("isPrivateBoard", () => {
  it("rejects Workday sites for internal, private, confidential, referral and redeployment hiring", () => {
    for (const id of [
      "spgi.wd5/spgi_internal",
      "ms.wd5/private",
      "bpinternational.wd3/bpprivateexternalcareerssite",
      "gevernova.wd5/Only_Confidential_Executive_Recruiting",
      "jj.wd5/DisplacedEmployees",
      "jj.wd5/NonCompetetiveHiring",
      "medtronic.wd1/RedeploymentMedtronicCareers",
      "pwc.wd3/NonPublic_Postings",
      "lgt.wd3/linkonly",
      "westernunion.wd5/hiddenwujobs",
      "acme.wd3/Employee_Referrals",
    ])
      assert.equal(isPrivateBoard("workday", id), true, id);
  });

  it("keeps public Workday sites, whatever their tenant is called", () => {
    for (const id of [
      "bpinternational.wd3/bpCareers",
      "fastretailing.wd3/store_staff_au_Uniqlo",
      "acciona.wd3/ACCIONA_Employment_Channel",
      "cba.wd3/Private_Ad",
      "TRowePrice.wd5/TRowePriceInternational",
    ])
      assert.equal(isPrivateBoard("workday", id), false, id);
  });

  it("rejects other boards for referral-only or internal hiring, not companies with private in their name", () => {
    assert.equal(isPrivateBoard("greenhouse", "referralsuseonly"), true);
    assert.equal(isPrivateBoard("lever", "acme-internal"), true);
    assert.equal(isPrivateBoard("greenhouse", "privatehealthcareaustralia"), false);
    assert.equal(isPrivateBoard("greenhouse", "elastic"), false);
  });
});

describe("boardIdsIn", () => {
  it("reads ids only from the board's own sources, as discovery does", () => {
    assert.deepEqual(
      boardIdsIn("lever", ["https://jobs.lever.co/Acme/123", "https://jobs.lever.co/robots.txt", "https://boards.greenhouse.io/other"]),
      ["acme"],
    );
    assert.deepEqual(boardIdsIn("teamtailor", ["https://bellroy.teamtailor.com/jobs/1", "https://www.teamtailor.com/"]), ["bellroy"]);
  });

  it("reads a Recruitee company from its subdomain", () => {
    assert.deepEqual(
      boardIdsIn("recruitee", ["https://11bitstudios.recruitee.com/o/expert", "https://www.recruitee.com/", "https://api.recruitee.com/x"]),
      ["11bitstudios"],
    );
  });

  it("reads a Breezy company from its subdomain", () => {
    assert.deepEqual(boardIdsIn("breezy", ["https://accredible.breezy.hr/p/123-nurse", "https://app.breezy.hr/signin"]), ["accredible"]);
  });

  it("reads a Pinpoint company from its subdomain", () => {
    assert.deepEqual(boardIdsIn("pinpoint", ["https://nccgroup.pinpointhq.com/en/postings/4706d777", "https://www.pinpointhq.com/"]), [
      "nccgroup",
    ]);
  });

  it("reads a Personio company from either domain, once", () => {
    assert.deepEqual(
      boardIdsIn("personio", [
        "https://1komma5grad.jobs.personio.com/job/2901011",
        "https://1komma5grad.jobs.personio.de/",
        "https://acme.jobs.personio.de/",
        "https://www.personio.com/",
      ]),
      ["1komma5grad", "acme"],
    );
  });

  it("reads a SmartRecruiters company from either host's first path segment, leaving out site paths", () => {
    assert.deepEqual(
      boardIdsIn("smartrecruiters", [
        "https://jobs.smartrecruiters.com/AuroraDairies/6000000001580775-farm-manager",
        "https://careers.smartrecruiters.com/AristaNetworks",
        "https://jobs.smartrecruiters.com/oneclick-ui/company/x",
        "https://jobs.smartrecruiters.com/external-referrals/1",
        "https://jobs.smartrecruiters.com/robots.txt",
        "https://c.smartrecruiters.com/about-us/",
      ]),
      ["auroradairies", "aristanetworks"],
    );
  });

  it("reads a Rippling board after any locale in the path", () => {
    assert.deepEqual(
      boardIdsIn("rippling", [
        "https://ats.rippling.com/advanced-navigation/jobs/12021cb0",
        "https://ats.rippling.com/en-AU/arkeuscareer/jobs",
        "https://ats.rippling.com/es-419/advanced-navigation/jobs",
        "https://ats.rippling.com/robots.txt",
      ]),
      ["advanced-navigation", "arkeuscareer"],
    );
  });

  it("reads a JobAdder client's id and page name", () => {
    assert.deepEqual(
      boardIdsIn("jobadder", [
        "https://clientapps.jobadder.com/10107/team-rehab-solutions/1136391/speech-pathologist",
        "https://clientapps.jobadder.com/10107/team-rehab-solutions",
        "https://clientapps.jobadder.com/41217/cardno/3802196",
        "https://clientapps.jobadder.com/",
        "https://clientapps.jobadder.com/robots.txt",
      ]),
      ["10107/team-rehab-solutions", "41217/cardno"],
    );
  });

  it("marks a Lever board on the EU instance", () => {
    assert.deepEqual(
      boardIdsIn("lever", [
        "https://jobs.eu.lever.co/InnoGames/abc",
        "https://jobs.lever.co/acme",
        "https://jobs.eu.lever.co/acme-referrals/1",
      ]),
      ["acme", "eu/innogames"],
    );
  });

  it("leaves out referral and internal boards", () => {
    assert.deepEqual(boardIdsIn("lever", ["https://jobs.lever.co/acme-referrals/1"]), []);
  });
});
