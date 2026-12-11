import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchDescription, fetchJobs, toJob } from "../oracle.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Each URL answers with the response its handler gives, robots.txt with none (no rules); every other URL is recorded.
function serve(handler: (url: string) => Response): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string) => {
    if (String(input).endsWith("/robots.txt")) return new Response("", { status: 404 });
    asked.push(String(input));
    return handler(String(input));
  }) as typeof fetch;
  return asked;
}

// Oracle Recruiting Cloud's search answer, as its career site reads it (trimmed).
const requisition = (id: number, title: string, location = "Sydney, NSW, Australia") => ({
  Id: String(id),
  Title: title,
  PostedDate: "2026-12-03",
  PrimaryLocation: location,
  PrimaryLocationCountry: location.endsWith("Australia") ? "AU" : "GB",
  WorkplaceType: "Hybrid",
  JobSchedule: null,
  secondaryLocations: [],
});
const answer = (total: number, list: unknown[]) => Response.json({ items: [{ TotalJobsCount: total, requisitionList: list }] });

describe("oracle fetchJobs", () => {
  it("pages through a site's jobs, 100 at a time, until it has them all", async () => {
    const first = Array.from({ length: 100 }, (_, i) => requisition(1000 + i, `Analyst ${i}`));
    const asked = serve((url) =>
      url.includes("offset=0,") ? answer(101, first) : answer(101, [requisition(72523, "Software Automation Engineer")]),
    );
    const res = await fetchJobs("ebuu.fa.ap1/CX");
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 101);
    assert.equal(asked.length, 2);
    assert.match(asked[0]!, /^https:\/\/ebuu\.fa\.ap1\.oraclecloud\.com\/hcmRestApi\/resources\/latest\/recruitingCEJobRequisitions\?/);
    assert.match(asked[1]!, /finder=findReqs;siteNumber=CX,limit=100,offset=100,/);
  });

  it("maps a requisition: place, posting date, work mode and the job's page on the career site", () => {
    const job = toJob(requisition(72523, "Software Automation Engineer", "Surfers Paradise, QLD, Australia"), "ebuu.fa.ap1", "CX")!;
    assert.equal(job.city, "Surfers Paradise");
    assert.equal(job.state, "Queensland");
    assert.equal(job.country, "Australia");
    assert.equal(job.applyUrl, "https://ebuu.fa.ap1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/72523");
    assert.equal(job.metadata.postedAt, "2026-12-03T00:00:00.000Z");
    assert.equal(job.metadata.workMode, "hybrid");
    assert.equal(toJob(requisition(1, "Director", "London, England, United Kingdom"), "ebuu.fa.ap1", "CX")!.country, null);
    assert.equal(toJob({ ...requisition(1, "x"), Id: "abc" }, "ebuu.fa.ap1", "CX"), null);
  });

  it("fails, closing nothing, when a page doesn't load or the API changes shape", async () => {
    const first = Array.from({ length: 100 }, (_, i) => requisition(1000 + i, `Analyst ${i}`));
    serve((url) => (url.includes("offset=0,") ? answer(150, first) : new Response("", { status: 404 })));
    assert.deepEqual(await fetchJobs("ebuu.fa.ap1/CX"), { ok: false, reason: "HTTP 404", status: 404 });
    serve(() => Response.json({ items: [{ jobs: [] }] }));
    assert.equal((await fetchJobs("ebuu.fa.ap1/CX")).ok, false);
    assert.equal((await fetchJobs("westpac")).ok, false, "not a board id");
  });

  it("asks for nothing robots.txt disallows", async () => {
    const sent: string[] = [];
    globalThis.fetch = (async (input: string) => {
      sent.push(String(input));
      return String(input).endsWith("/robots.txt") ? new Response("User-agent: *\nDisallow: /hcmRestApi/\n") : new Response("{}");
    }) as typeof fetch;
    assert.equal((await fetchJobs("hdpc.fa.us2/CX")).ok, false);
    assert.deepEqual(sent, ["https://hdpc.fa.us2.oraclecloud.com/robots.txt"]);
  });
});

describe("oracle fetchDescription", () => {
  it("joins the ad's description, responsibilities and qualifications, the last two under their own headings", async () => {
    const asked = serve(() =>
      Response.json({
        items: [
          {
            ExternalDescriptionStr: "<p>Join Westpac.</p>",
            ExternalResponsibilitiesStr: "<ul><li>Lend</li></ul>",
            ExternalQualificationsStr: "<ul><li>A degree</li></ul>",
          },
        ],
      }),
    );
    assert.deepEqual(await fetchDescription("ebuu.fa.ap1/CX", "72523"), {
      ok: true,
      description:
        "<p>Join Westpac.</p>\n<h3>Responsibilities</h3><ul><li>Lend</li></ul>\n<h3>Qualifications</h3><ul><li>A degree</li></ul>",
    });
    assert.match(asked[0]!, /finder=ById;Id=%2272523%22,siteNumber=CX$/);
  });
});
