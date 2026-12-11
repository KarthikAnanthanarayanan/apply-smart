import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { boardIdFrom, isPrivateBoard, readBlock, verifyCandidates } from "../discoverCompanies.js";
import { VERIFY } from "../discoverySettings.js";

// Serves Workable's account API by the account in the URL, recording each account requested; anything else is a 404.
function serveWorkable(respond: (account: string) => Response): string[] {
  const requested: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const account = /widget\/accounts\/([^?]+)/.exec(String(url))?.[1];
    if (!account) return new Response("", { status: 404 });
    requested.push(account);
    return respond(account);
  }) as typeof fetch;
  return requested;
}
const sydneyJob = { shortcode: "E6B", title: "Nurse", city: "Sydney", country: "Australia" };
const account = (name: string | null) => Response.json({ name, jobs: [sydneyJob] });

describe("verifyCandidates", () => {
  VERIFY.retryPauseMs = 0;
  const candidate = (id: string) => ({ job_board: "workable" as const, company_board_id: id });
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("saves the board's own name, else the tidied board id", async () => {
    serveWorkable((id) => account(id === "bellroy" ? "Bellroy" : null));
    const { kept } = await verifyCandidates([candidate("acme-co"), candidate("bellroy")]);
    assert.deepEqual(kept.map((c) => c.name).sort(), ["Acme Co", "Bellroy"]);
  });

  it("tries boards that failed for a passing reason again, and skips the rest", async () => {
    const requested = serveWorkable((id) => {
      if (id === "gone") return new Response("", { status: 404 });
      if (id === "busy" && requested.filter((r) => r === "busy").length === 1) return new Response("", { status: 500 });
      if (id === "slow") throw new TypeError("fetch failed");
      return account("Acme");
    });
    const { kept, skipped } = await verifyCandidates([candidate("busy"), candidate("gone"), candidate("slow"), candidate("fine")]);
    assert.deepEqual(kept.map((c) => c.company_board_id).sort(), ["busy", "fine"]);
    assert.equal(skipped, 2); // gone, and slow, which failed again
    assert.deepEqual(requested, ["busy", "gone", "slow", "fine", "busy", "slow"]);
  });
});

describe("readBlock", () => {
  const block = { key: "com,lever,jobs)/", file: "cdx-00001.gz", offset: 0, length: 10 };
  const respond = (body: Buffer) => {
    globalThis.fetch = (async () => new Response(new Uint8Array(body), { status: 206 })) as typeof fetch;
  };
  const realFetch = globalThis.fetch;

  it("reads the urls under every source's prefix, with that source's job board", async () => {
    respond(
      gzipSync(
        [
          'co,lever,jobs)/acme 2026 {"url": "https://jobs.lever.co/acme"}',
          'com,teamtailor,bellroy)/jobs 2026 {"url": "https://bellroy.teamtailor.com/jobs"}',
          'org,other)/x 2026 {"url": "x"}',
        ].join("\n"),
      ),
    );
    assert.deepEqual(await readBlock("CC-MAIN-2026-44", block), [
      { jobBoard: "lever", url: "https://jobs.lever.co/acme" },
      { jobBoard: "teamtailor", url: "https://bellroy.teamtailor.com/jobs" },
    ]);
    globalThis.fetch = realFetch;
  });

  it("says a block that isn't valid gzip couldn't be read, instead of throwing", async () => {
    respond(Buffer.from("<html>Slow Down</html>"));
    assert.equal(await readBlock("CC-MAIN-2026-44", block), null);
    respond(gzipSync("co,lever,jobs)/acme 2026 {}\n").subarray(0, 12)); // cut short
    assert.equal(await readBlock("CC-MAIN-2026-44", block), null);
    globalThis.fetch = realFetch;
  });
});

describe("isPrivateBoard", () => {
  it("rejects boards for internal, confidential, referral, redeployment and unlisted hiring", () => {
    for (const id of [
      "spgi.wd5/spgi_internal",
      "gevernova.wd5/Only_Confidential_Executive_Recruiting",
      "jj.wd5/DisplacedEmployees",
      "jj.wd5/NonCompetetiveHiring",
      "medtronic.wd1/RedeploymentMedtronicCareers",
      "pwc.wd3/NonPublic_Postings",
      "lgt.wd3/linkonly",
      "westernunion.wd5/hiddenwujobs",
      "acme.wd3/Employee_Referrals",
      "referralsuseonly",
      "acme-internal",
      "eu/acme-referrals",
    ])
      assert.equal(isPrivateBoard(id), true, id);
  });

  it("keeps public boards, whatever their Workday tenant is called, and unadvertised ads anyone can apply to", () => {
    for (const id of [
      "bpinternational.wd3/bpCareers",
      "fastretailing.wd3/store_staff_au_Uniqlo",
      "acciona.wd3/ACCIONA_Employment_Channel",
      "cba.wd3/Private_Ad",
      "bpinternational.wd3/bpprivateexternalcareerssite",
      "TRowePrice.wd5/TRowePriceInternational",
      "privatehealthcareaustralia",
      "90922/employee-matters",
      "elastic",
    ])
      assert.equal(isPrivateBoard(id), false, id);
  });
});

describe("boardIdFrom", () => {
  it("reads a board's id, and nothing from the vendor's own pages", () => {
    assert.deepEqual(
      ["https://jobs.lever.co/Acme/123", "https://jobs.lever.co/robots.txt", "https://boards.greenhouse.io/embed/job_board?for=acme"].map(
        (url) => boardIdFrom(url.includes("lever") ? "lever" : "greenhouse", url),
      ),
      ["acme", null, "acme"],
    );
    assert.deepEqual(
      ["https://bellroy.teamtailor.com/jobs/1", "https://www.teamtailor.com/"].map((url) => boardIdFrom("teamtailor", url)),
      ["bellroy", null],
    );
  });

  it("reads a SmartRecruiters company from its careers page", () => {
    assert.deepEqual(
      ["https://careers.smartrecruiters.com/AristaNetworks", "https://careers.smartrecruiters.com/robots.txt"].map((url) =>
        boardIdFrom("smartrecruiters", url),
      ),
      ["aristanetworks", null],
    );
  });

  it("reads a Rippling board after any locale in the path", () => {
    assert.deepEqual(
      [
        "https://ats.rippling.com/advanced-navigation/jobs/12021cb0",
        "https://ats.rippling.com/en-AU/arkeuscareer/jobs",
        "https://ats.rippling.com/es-419/advanced-navigation/jobs",
        "https://ats.rippling.com/robots.txt",
      ].map((url) => boardIdFrom("rippling", url)),
      ["advanced-navigation", "arkeuscareer", "advanced-navigation", null],
    );
  });

  it("reads a JobAdder client's id and page name", () => {
    assert.deepEqual(
      [
        "https://clientapps.jobadder.com/10107/team-rehab-solutions/1136391/speech-pathologist",
        "https://clientapps.jobadder.com/41217/cardno/3802196",
        "https://clientapps.jobadder.com/",
        "https://clientapps.jobadder.com/robots.txt",
      ].map((url) => boardIdFrom("jobadder", url)),
      ["10107/team-rehab-solutions", "41217/cardno", null, null],
    );
  });

  it("marks a Lever board on the EU instance", () => {
    assert.deepEqual(
      ["https://jobs.eu.lever.co/InnoGames/abc", "https://jobs.lever.co/acme"].map((url) => boardIdFrom("lever", url)),
      ["eu/innogames", "acme"],
    );
  });
});
