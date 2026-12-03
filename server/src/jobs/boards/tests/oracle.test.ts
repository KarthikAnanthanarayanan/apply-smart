import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fetchDescription, fetchJobs, toJob, type Get } from "../oracle.js";
import { clearRobotsCache } from "../../lists/politeFetch.js";
import { boardOf } from "../../discovery/discoverCompanies.js";

const realFetch = globalThis.fetch;
beforeEach(clearRobotsCache);
afterEach(() => {
  globalThis.fetch = realFetch;
});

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
const answer = (total: number, list: unknown[]) => ({
  ok: true as const,
  status: 200,
  url: "",
  text: JSON.stringify({ items: [{ TotalJobsCount: total, requisitionList: list }] }),
  contentType: "application/json",
});

describe("oracle fetchJobs", () => {
  it("pages through a site's jobs, 100 at a time, until it has them all", async () => {
    const asked: string[] = [];
    const first = Array.from({ length: 100 }, (_, i) => requisition(1000 + i, `Analyst ${i}`));
    const get: Get = async (url) => {
      asked.push(url);
      return url.includes("offset=0,") ? answer(101, first) : answer(101, [requisition(72523, "Software Automation Engineer")]);
    };
    const res = await fetchJobs("ebuu.fa.ap1/CX", get);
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
    const secondFails: Get = async (url) =>
      url.includes("offset=0,") ? answer(150, first) : { ok: false, status: 502, reason: "HTTP 502", transient: true };
    assert.deepEqual(await fetchJobs("ebuu.fa.ap1/CX", secondFails), { ok: false, reason: "HTTP 502", status: 502 });
    const reshaped: Get = async () => ({ ...answer(0, []), text: JSON.stringify({ items: [{ jobs: [] }] }) });
    assert.equal((await fetchJobs("ebuu.fa.ap1/CX", reshaped)).ok, false);
    assert.equal((await fetchJobs("westpac", async () => answer(0, []))).ok, false, "not a board id");
  });

  it("asks for nothing robots.txt disallows", async () => {
    const sent: string[] = [];
    globalThis.fetch = (async (input: string) => {
      sent.push(String(input));
      return String(input).endsWith("/robots.txt") ? new Response("User-agent: *\nDisallow: /hcmRestApi/\n") : new Response("{}");
    }) as typeof fetch;
    assert.equal((await fetchJobs("ebuu.fa.ap1/CX")).ok, false);
    assert.deepEqual(sent, ["https://ebuu.fa.ap1.oraclecloud.com/robots.txt"]);
  });
});

describe("oracle fetchDescription", () => {
  it("joins the ad's description, responsibilities and qualifications", async () => {
    let asked = "";
    const get: Get = async (url) => {
      asked = url;
      return {
        ok: true,
        status: 200,
        url,
        contentType: "application/json",
        text: JSON.stringify({
          items: [{ ExternalDescriptionStr: "<p>Join Westpac.</p>", ExternalQualificationsStr: "<ul><li>A degree</li></ul>" }],
        }),
      };
    };
    assert.deepEqual(await fetchDescription("ebuu.fa.ap1/CX", "72523", get), {
      ok: true,
      description: "<p>Join Westpac.</p>\n<ul><li>A degree</li></ul>",
    });
    assert.match(asked, /finder=ById;Id=%2272523%22,siteNumber=CX$/);
  });
});

describe("oracle boardOf", () => {
  it("reads the pod and site from any career site page", () => {
    assert.deepEqual(boardOf("https://ebuu.fa.ap1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/72523"), {
      jobBoard: "oracle",
      boardId: "ebuu.fa.ap1/CX",
    });
    assert.equal(boardOf("https://ebuu.fa.ap1.oraclecloud.com/fscmUI/faces/FuseWelcome"), null);
  });
});
