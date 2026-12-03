import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { blockContent, fetchDescription, fetchJobs, readListing, type Get } from "../pageup.js";
import { clearRobotsCache } from "../../lists/politeFetch.js";
import { boardOf } from "../../discovery/discoverCompanies.js";

const realFetch = globalThis.fetch;
beforeEach(clearRobotsCache);
afterEach(() => {
  globalThis.fetch = realFetch;
});

// A PageUp listing page as careers.pageuppeople.com serves it (trimmed).
const row = (id: number, title: string, location: string) => `
    <tr>
      <td><a class="job-link" href="/513/cw/en/job/${id}/${title.toLowerCase().replace(/ /g, "-")}">${title}</a></td>
      <td><span class="location">${location}</span></td>
      <td>HEW 8 ($124,343 - $137,251)</td>
      <td><span class="close-date"><time datetime="2027-01-03T12:55:00Z">3 Jan 2027 </time></span></td>
    </tr>
    <tr class="summary"><td colspan="4">About ${title}.</td></tr>`;
const listing = (rows: string[], nextPage: number | null) => `<html><head><title>Job Search - Jobs at Monash</title></head><body>
  <table><tbody id="search-results-content">${rows.join("")}</tbody></table>
  ${nextPage ? `<a class="more-link button" title="More Jobs" data-page="${nextPage}" data-page-items="100">More Jobs</a>` : ""}
  </body></html>`;

function page(text: string) {
  return { ok: true as const, status: 200, url: "", text, contentType: "text/html" };
}

describe("pageup readListing", () => {
  it("reads each row's id, title, place, salary, closing time and summary", () => {
    assert.deepEqual(readListing(listing([row(699913, "Programs Manager", "Melbourne City campus")], null), "513/cw"), [
      {
        id: "699913",
        slug: "programs-manager",
        title: "Programs Manager",
        location: "Melbourne City campus",
        salary: "HEW 8 ($124,343 - $137,251)",
        closes: "2027-01-03T12:55:00Z",
        summary: "About Programs Manager.",
      },
    ]);
  });

  it("ignores links to another client's site", () => {
    const other = row(5, "Elsewhere", "Sydney").replace("/513/cw/", "/999/cw/");
    assert.deepEqual(readListing(listing([other], null), "513/cw"), []);
  });
});

describe("pageup fetchJobs", () => {
  it("pages through the listing while it offers more, and places campuses on a board with Australian jobs", async () => {
    const asked: string[] = [];
    const get: Get = async (url) => {
      asked.push(url);
      return url.includes("page=1&")
        ? page(listing([row(1, "Programs Manager", "Caulfield campus"), row(2, "Research Fellow", "Clayton campus")], 2))
        : page(listing([row(3, "Lecturer", "Malaysia campus"), row(1, "Programs Manager", "Caulfield campus")], null));
    };
    const res = await fetchJobs("513/cw", get);
    assert.ok(res.ok);
    assert.deepEqual(asked, [
      "https://careers.pageuppeople.com/513/cw/en/listing/?page=1&page-items=100",
      "https://careers.pageuppeople.com/513/cw/en/listing/?page=2&page-items=100",
    ]);
    assert.equal(res.companyName, "Monash");
    assert.deepEqual(
      res.jobs.map((job) => [job.boardJobId, job.city, job.state, job.country]),
      [
        ["1", "Caulfield", "Victoria", "Australia"],
        ["2", "Clayton", "Victoria", "Australia"], // read as Australian: the board's other jobs are
        ["3", null, null, null],
      ],
    );
    assert.equal(res.jobs[0]!.applyUrl, "https://careers.pageuppeople.com/513/cw/en/job/1/programs-manager");
  });

  it("fails, closing nothing, when any page doesn't load or isn't a listing", async () => {
    const secondFails: Get = async (url) =>
      url.includes("page=1&")
        ? page(listing([row(1, "Programs Manager", "Clayton campus")], 2))
        : { ok: false, status: 503, reason: "HTTP 503", transient: true };
    assert.deepEqual(await fetchJobs("513/cw", secondFails), { ok: false, reason: "HTTP 503", status: 503 });
    assert.equal((await fetchJobs("513/cw", async () => page("<html><title>Maintenance</title></html>"))).ok, false);
    assert.equal((await fetchJobs("monash", async () => page(listing([], null)))).ok, false, "not a board id");
  });

  it("asks for nothing robots.txt disallows", async () => {
    const sent: string[] = [];
    globalThis.fetch = (async (input: string) => {
      sent.push(String(input));
      return String(input).endsWith("/robots.txt") ? new Response("User-agent: *\nDisallow: /513/\n") : new Response(listing([], null));
    }) as typeof fetch;
    assert.equal((await fetchJobs("513/cw")).ok, false);
    assert.deepEqual(sent, ["https://careers.pageuppeople.com/robots.txt"]);
  });
});

describe("pageup fetchDescription", () => {
  it("reads the ad's whole content block, nested blocks included", async () => {
    const html = `<div id="job"><div id="job-content"><div class="jobdets"><h3>Programs Manager</h3><p>Lead our programs.</p></div><p>Apply by 3 January.</p></div><div id="footer">x</div></div>`;
    const res = await fetchDescription("513/cw", "699913", async () => page(html));
    assert.deepEqual(res, {
      ok: true,
      description: `<div class="jobdets"><h3>Programs Manager</h3><p>Lead our programs.</p></div><p>Apply by 3 January.</p>`,
    });
    assert.equal(blockContent("<div id='x'>", /<div id='job-content'>/), null);
  });
});

describe("pageup boardOf", () => {
  it("reads a client's site from any of its pages, and never a test site", () => {
    assert.deepEqual(boardOf("https://careers.pageuppeople.com/513/cw/en/job/699913/programs-manager"), {
      jobBoard: "pageup",
      boardId: "513/cw",
    });
    assert.deepEqual(boardOf("https://careers.pageuppeople.com/513/CW/en/listing/"), { jobBoard: "pageup", boardId: "513/cw" });
    assert.equal(boardOf("https://careers.pageuppeople.com/513/uat/en/listing/"), null);
  });
});
