import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchDescription, fetchJobs, readJobList } from "../jobadder.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=UTF-8" } });
const card = (id: number, title: string, date: string, details: string[]) => `
  <div class="col-md-6 col-xs-12 job_items">
    <div class="pricing-item price_item2">
      <h2><a href="/10107/team-rehab-solutions/${id}/slug" title="View Job" class="viewjob">${title}</a></h2>
      <h3><sub>${date}</sub></h3>
      <ul class="list">${details.map((d) => `<li><i class="icofont icofont-check-circled"></i>${d}</li>`).join("")}</ul>
      <p class="job_snippet">Snippet...</p>
      <a href="/10107/team-rehab-solutions/${id}/slug" class="btn theme_btn">View Job</a>
    </div>
  </div>`;
const page = (...cards: string[]) => `<html><head><title>Jobs at Team Rehab Solutions</title></head><body>${cards.join("")}</body></html>`;

describe("jobadder readJobList", () => {
  it("reads each card's job id, title, date and details", () => {
    const jobs = readJobList(
      page(card(1136391, "Speech Pathologist | Brisbane", "02nd December, 2026", ["Clinical", "Brisbane", "Permanent / Full Time"])),
      "10107/team-rehab-solutions",
    );
    assert.deepEqual(jobs, [
      {
        id: "1136391",
        title: "Speech Pathologist | Brisbane",
        date: "2026-12-02T00:00:00.000Z",
        details: ["Clinical", "Brisbane", "Permanent / Full Time"],
      },
    ]);
  });

  it("decodes the title and ignores links to other clients", () => {
    const other = card(5, "Elsewhere", "1st May, 2026", []).replaceAll("/10107/team-rehab-solutions/", "/999/other/");
    const jobs = readJobList(page(card(7, "R&amp;D Lead", "1st May, 2026", []), other), "10107/team-rehab-solutions");
    assert.deepEqual(
      jobs.map((j) => j.title),
      ["R&D Lead"],
    );
  });
});

describe("jobadder listed dates", () => {
  it("reads the day as listed, and nothing else", () => {
    const dates = ["21st November, 2026", "3rd March 2026", "31st February, 2026", "yesterday"];
    const jobs = readJobList(page(...dates.map((date, i) => card(i + 1, "Nurse", date, []))), "10107/team-rehab-solutions");
    assert.deepEqual(
      jobs.map((job) => job.date),
      ["2026-11-21T00:00:00.000Z", "2026-03-03T00:00:00.000Z", null, null],
    );
  });
});

describe("jobadder fetchJobs", () => {
  it("places a job by the detail before its work type, after one or two categories", async () => {
    globalThis.fetch = (async () =>
      html(
        page(
          card(1, "Fitter", "1st May, 2026", ["Trades", "Maintenance", "Melbourne", "Contract"]),
          card(2, "Accountant", "1st May, 2026", ["Accounting", "Fully Remote, AUS", "Permanent / Full Time"]),
          card(3, "Carpenter", "1st May, 2026", ["Trades", "Bay of Plenty", "Permanent / Full Time"]),
          card(4, "Labourer", "1st May, 2026", []),
        ),
      )) as typeof fetch;
    const res = await fetchJobs("10107/team-rehab-solutions");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => [j.boardJobId, j.city, j.state, j.country, j.metadata.workMode === "remote"]),
      [
        ["1", "Melbourne", "Victoria", "Australia", false],
        ["2", null, null, "Australia", true],
        ["3", null, null, null, false],
        ["4", null, null, null, false],
      ],
    );
    assert.equal(res.jobs[0]!.applyUrl, "https://clientapps.jobadder.com/10107/team-rehab-solutions/1");
    assert.equal(res.companyName, "Team Rehab Solutions");
  });

  it("says a client that doesn't exist isn't found, though the page answers 200", async () => {
    globalThis.fetch = (async () => html("<html><head><title>clientapps.jobadder.com</title></head><body></body></html>")) as typeof fetch;
    const res = await fetchJobs("99999999/nobody");
    assert.equal(res.ok, false);
    assert.match(res.ok ? "" : res.reason, /not found/);
  });
});

describe("jobadder fetchDescription", () => {
  it("is the ad between the job's date and its apply button", async () => {
    globalThis.fetch = (async () =>
      html(`<p>Short summary</p><h3 style="padding-bottom:3rem;"><sub>02nd December, 2026</sub></h3>
        <p class="job_snippet"><strong>About the Role</strong><br><ul><li>Therapy</li></ul></p>
        <a href="/10107/team-rehab-solutions/1136391/slug/apply" class="btn theme_btn">Apply For Job</a>`)) as typeof fetch;
    assert.deepEqual(await fetchDescription("10107/team-rehab-solutions", "1136391"), {
      ok: true,
      description: "<strong>About the Role</strong><br><ul><li>Therapy</li></ul>",
    });
  });
});
