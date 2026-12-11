import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ENDPOINT, fetchJobs, prospleCredentials, toJob, type Post, type ProspleDeps } from "../prosple.js";
import { clearRobotsCache, type PoliteOptions } from "../../web/politeFetch.js";
import { filterJobs } from "../../ingest/ingestJobs.js";

// Shaped as Prosple's docs describe opportunitiesSearch's answer (their example blocks weren't readable).
const fixture = (name: string) => readFileSync(new URL(`./fixtures/prosple/${name}.json`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-04T00:00:00.000Z");
const ORIGIN = "https://au.prosple.com";

const ok = (text: string) => ({ ok: true as const, status: 200, url: ENDPOINT, text, contentType: "application/json" });

function deps(post: Post, credentials: ProspleDeps["credentials"] = { clientId: "id-1", clientSecret: "secret-1" }) {
  const pauses: number[] = [];
  return { deps: { post, credentials, pause: async (ms: number) => pauses.push(ms), now: () => NOW }, pauses };
}

const realFetch = globalThis.fetch;
beforeEach(clearRobotsCache);
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("prosple fetchJobs", () => {
  it("pages through Australia's graduate jobs and internships by cursor, with our credentials, pausing between pages", async () => {
    const asked: PoliteOptions[] = [];
    const { deps: d, pauses } = deps(async (url, options) => {
      assert.equal(url, ENDPOINT);
      asked.push(options);
      return ok(fixture(asked.length === 1 ? "page1" : "page2"));
    });
    const res = await fetchJobs("6", d);
    assert.ok(res.ok);
    // The London role is read, then left out by ingest (no Australian place); the other two are Australia's.
    assert.deepEqual(
      res.jobs.map((job) => [job.boardJobId, job.country]),
      [
        ["40211", "Australia"],
        ["40198", "Australia"],
        ["40102", null],
      ],
    );
    assert.equal(asked.length, 2);
    assert.deepEqual(pauses, [1_000]);
    const first = (asked[0]!.json as { variables: { parameters: Record<string, unknown> } }).variables.parameters;
    assert.deepEqual(first, {
      siteID: "6",
      opportunityTypes: ["GRADUATE_JOB", "INTERNSHIP"],
      includeExpired: false,
      locationFilter: { location: "Australia" },
      range: { limit: 8, offset: 0 },
      sortBy: { criteria: "NEWEST_OPPORTUNITIES", direction: "DESC" },
    });
    const second = (asked[1]!.json as { variables: { parameters: { range: unknown } } }).variables.parameters;
    assert.deepEqual(second.range, { limit: 8, searchAfter: ["1764806400000", "40211"] });
    assert.deepEqual(asked[0]!.headers, { "x-prosple-client-id": "id-1", "x-prosple-client-secret": "secret-1" });
  });

  it("without credentials, logs that it skipped and asks for nothing", async () => {
    let sent = 0;
    const logged: string[] = [];
    const log = console.log;
    console.log = (line: string) => logged.push(line);
    try {
      const res = await fetchJobs("6", deps(async () => (sent++, ok("{}")), null).deps);
      assert.deepEqual(res, { ok: false, reason: "no credentials, skipped", skipped: true });
    } finally {
      console.log = log;
    }
    assert.equal(sent, 0);
    assert.deepEqual(logged, ["prosple: no credentials, skipped"]);
  });

  it("reads its credentials from the server's env: both, or none", () => {
    assert.deepEqual(prospleCredentials({ PROSPLE_CLIENT_ID: " a ", PROSPLE_CLIENT_SECRET: "b" }), { clientId: "a", clientSecret: "b" });
    assert.equal(prospleCredentials({ PROSPLE_CLIENT_ID: "a" }), null);
    assert.equal(prospleCredentials({}), null);
  });

  it("fails, closing nothing, when a page doesn't load, Prosple refuses us, errors or changes shape, or stops early", async () => {
    const secondFails: Post = async (_url, options) =>
      (options.json as { variables: { parameters: { range: { offset?: number } } } }).variables.parameters.range.offset === 0
        ? ok(fixture("page1"))
        : { ok: false, status: 502, reason: "HTTP 502", transient: true };
    assert.deepEqual(await fetchJobs("6", deps(secondFails).deps), { ok: false, reason: "HTTP 502", status: 502 });

    const refused: Post = async () => ({ ok: false, status: 401, reason: "HTTP 401", transient: false });
    assert.deepEqual(await fetchJobs("6", deps(refused).deps), {
      ok: false,
      reason: "Prosple refused our credentials (HTTP 401)",
      status: 401,
    });

    const invalid: Post = async () => ({
      ok: false,
      status: 500,
      reason: "HTTP 500",
      transient: true,
      errorBody: '{"errors":[{"message":"Invalid Client Credentials.","extensions":{"code":"UNAUTHENTICATED"}}]}',
    });
    assert.deepEqual(await fetchJobs("6", deps(invalid).deps), {
      ok: false,
      reason: "Prosple refused our credentials (HTTP 500)",
      status: 500,
    });

    const errors: Post = async () => ok(JSON.stringify({ errors: [{ message: "Field limit exceeded" }], data: null }));
    assert.deepEqual(await fetchJobs("6", deps(errors).deps), { ok: false, reason: "Prosple: Field limit exceeded" });

    const reshaped: Post = async () => ok(JSON.stringify({ data: { opportunitiesSearch: { results: [] } } }));
    assert.equal((await fetchJobs("6", deps(reshaped).deps)).ok, false);

    const page = JSON.parse(fixture("page2"));
    page.data.opportunitiesSearch.resultCount = 40;
    const stopsEarly: Post = async () => ok(JSON.stringify(page));
    assert.deepEqual(await fetchJobs("6", deps(stopsEarly).deps), { ok: false, reason: "read 1 of the 40 roles Prosple lists" });

    assert.equal((await fetchJobs("99", deps(async () => ok("{}")).deps)).ok, false, "a site we don't know the pages of");
  });

  it("asks for nothing robots.txt disallows", async () => {
    const sent: string[] = [];
    globalThis.fetch = (async (input: string) => {
      sent.push(String(input));
      return String(input).endsWith("/robots.txt") ? new Response("User-agent: *\nDisallow: /graphql\n") : new Response("{}");
    }) as typeof fetch;
    const res = await fetchJobs("6", { ...deps(async () => ok("{}")).deps, post: (await import("../../web/politeFetch.js")).politeGet });
    assert.equal(res.ok, false);
    assert.deepEqual(sent, ["https://gateway.prosple.com/robots.txt"]);
  });
});

describe("prosple toJob", () => {
  const [graduate, internship] = JSON.parse(fixture("page1")).data.opportunitiesSearch.opportunities;

  it("maps a role: employer, place, job type, work mode, dates, description and its Prosple page", () => {
    const job = toJob(graduate, ORIGIN, NOW)!;
    assert.equal(job.title, "2027 Technology Graduate Program");
    assert.equal(job.companyName, "Acme Bank");
    assert.equal(job.city, "Sydney");
    assert.equal(job.state, "New South Wales");
    assert.equal(job.country, "Australia");
    assert.equal(job.metadata.employmentType, "graduate");
    assert.equal(job.metadata.workMode, "hybrid");
    assert.equal(job.metadata.postedAt, "2026-11-24T00:00:00.000Z");
    assert.equal(job.updatedAt, "2026-11-24T00:00:00.000Z");
    assert.equal(job.applyUrl, "https://au.prosple.com/graduate-employers/acme-bank/jobs-internships/2027-technology-graduate-program");
    assert.equal(job.raw.closes_at, "2027-03-01T12:59:00.000Z");
    assert.equal(job.raw.description, "<p>Rotate through three technology teams over two years.</p>");
  });

  it("adds its Australian salary to the ad as a line the pay reader understands, and says when it's unpaid", () => {
    const salaried = (salary: object, more: object = {}) =>
      toJob({ ...graduate, minSalary: 69761, maxSalary: 94270, salary, ...more }, ORIGIN, NOW)!.raw.description;
    const ad = "<p>Rotate through three technology teams over two years.</p>";
    const aud = { label: "AUD" };
    assert.equal(salaried({ type: "range", rate: "annually", currency: aud }), `${ad}\n<p>Salary: $69,761 - $94,270 AUD per year</p>`);
    const hourly = salaried({ type: "fixed", rate: "hourly", currency: aud }, { minSalary: 32, maxSalary: 32 });
    assert.equal(hourly, `${ad}\n<p>Salary: $32 AUD per hour</p>`);
    const unpaid = salaried({ type: "unpaid", rate: null, currency: { label: null } }, { minSalary: 0, maxSalary: 0 });
    assert.equal(unpaid, `${ad}\n<p>Unpaid</p>`);
    assert.equal(salaried({ type: "range", rate: "annually", currency: aud }, { hideSalary: true }), ad);
    assert.equal(salaried({ type: "range", rate: "monthly", currency: { label: "MYR" } }), ad);
  });

  it("leaves a role whose page link is malformed without one, rather than failing the whole fetch", () => {
    assert.equal(toJob({ ...graduate, detailPageURL: "https://[not-a-host/x" }, ORIGIN, NOW)!.applyUrl, null);
  });

  it("places a remote role open in Australia in Australia, dated when Prosple added it until applications open", () => {
    const job = toJob(internship, ORIGIN, NOW)!;
    assert.equal(job.country, "Australia");
    assert.equal(job.city, null);
    assert.equal(job.metadata.employmentType, "internship");
    assert.equal(job.metadata.workMode, "remote");
    assert.equal(job.metadata.postedAt, "2026-11-18T00:00:00.000Z");
    assert.equal(job.updatedAt, "2026-11-18T00:00:00.000Z");
  });

  it("names the employer without its legal form", () => {
    const job = toJob({ ...graduate, parentEmployer: { title: "Acme Bank Pty Ltd" } }, ORIGIN, NOW)!;
    assert.equal(job.companyName, "Acme Bank");
  });

  it("keeps two employers' roles with the same title and place apart", () => {
    const other = { ...graduate, id: "40999", parentEmployer: { title: "Brightdata" } };
    const rows = filterJobs("prosple-company", [toJob(graduate, ORIGIN, NOW)!, toJob(other, ORIGIN, NOW)!], NOW);
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.company_name]),
      [
        ["40211", "Acme Bank"],
        ["40999", "Brightdata"],
      ],
    );
  });

  it("leaves out a role that has expired or closed for applications, or has no id or title", () => {
    assert.equal(toJob({ ...graduate, expired: true }, ORIGIN, NOW), null);
    assert.equal(toJob({ ...graduate, applicationsCloseDate: "2026-12-01T00:00:00.000Z" }, ORIGIN, NOW), null);
    assert.equal(toJob({ ...graduate, id: null }, ORIGIN, NOW), null);
    assert.equal(toJob({ ...graduate, title: "  " }, ORIGIN, NOW), null);
  });
});
