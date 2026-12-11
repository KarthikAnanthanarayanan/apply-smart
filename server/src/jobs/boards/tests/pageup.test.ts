import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchDescription, fetchJobs, readListing } from "../pageup.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Each URL answers with the page its handler gives, robots.txt with careers.pageuppeople.com's own (it disallows a test
// site); every other URL is recorded.
function serve(handler: (url: string) => Response): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string) => {
    if (String(input).endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /999/\n");
    asked.push(String(input));
    return handler(String(input));
  }) as typeof fetch;
  return asked;
}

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
    const asked = serve(
      (url) =>
        new Response(
          url.includes("page=1&")
            ? listing([row(1, "Programs Manager", "Caulfield campus"), row(2, "Research Fellow", "Clayton campus")], 2)
            : listing([row(3, "Lecturer", "Malaysia campus"), row(1, "Programs Manager", "Caulfield campus")], null),
        ),
    );
    const res = await fetchJobs("513/cw");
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
    serve((url) =>
      url.includes("page=1&")
        ? new Response(listing([row(1, "Programs Manager", "Clayton campus")], 2))
        : new Response("", { status: 404 }),
    );
    assert.deepEqual(await fetchJobs("513/cw"), { ok: false, reason: "HTTP 404", status: 404 });
    serve(() => new Response("<html><title>Maintenance</title></html>"));
    assert.equal((await fetchJobs("513/cw")).ok, false);
    assert.equal((await fetchJobs("monash")).ok, false, "not a board id");
  });

  it("asks for nothing robots.txt disallows", async () => {
    const asked = serve(() => new Response(listing([], null)));
    assert.equal((await fetchJobs("999/cw")).ok, false);
    assert.deepEqual(asked, []);
  });
});

describe("pageup fetchDescription", () => {
  it("reads the ad's whole content block, nested blocks included", async () => {
    const html = `<div id="job"><div id="job-content"><div class="jobdets"><h3>Programs Manager</h3><p>Lead our programs.</p></div><p>Apply by 3 January.</p></div><div id="footer">x</div></div>`;
    serve(() => new Response(html));
    const res = await fetchDescription("513/cw", "699913");
    assert.deepEqual(res, {
      ok: true,
      description: `<div class="jobdets"><h3>Programs Manager</h3><p>Lead our programs.</p></div><p>Apply by 3 January.</p>`,
    });
    serve(() => new Response("<div id='x'>"));
    assert.deepEqual(await fetchDescription("513/cw", "699913"), { ok: true, description: null });
  });
});
