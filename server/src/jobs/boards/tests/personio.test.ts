import assert from "node:assert/strict";
import { afterEach, before, describe, it } from "node:test";
import { fetchJobs, readFeed } from "../personio.js";
import { pacing } from "../shared/names.js";

const realFetch = globalThis.fetch;
before(() => {
  pacing.wait = async () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const xml = (body: string) => new Response(body, { headers: { "content-type": "text/xml" } });
const position = (id: string, office: string, extra = "") => `
<position>
  <id>${id}</id>
  <subcompany>Acme Energy GmbH</subcompany>
  <office>${office}</office>
  ${extra}
  <name>Product Manager &amp; Lead (m/f/d)</name>
  <jobDescriptions>
    <jobDescription>
      <name>Your role</name>
      <value><![CDATA[<p>Build <b>things</b> &amp; more</p>]]></value>
    </jobDescription>
    <jobDescription>
      <name>Your profile</name>
      <value><![CDATA[<ul><li>Python</li></ul>]]></value>
    </jobDescription>
  </jobDescriptions>
  <createdAt>2026-11-06T17:10:47+00:00</createdAt>
</position>`;
const feed = (...positions: string[]) => `<?xml version="1.0" encoding="UTF-8"?>\n<workzag-jobs>${positions.join("")}</workzag-jobs>`;

describe("personio readFeed", () => {
  it("reads each position, one or many, and its CDATA and entities", () => {
    const [one] = readFeed(feed(position("1", "Sydney")))!;
    assert.equal(one!.name, "Product Manager & Lead (m/f/d)");
    assert.deepEqual(one!.office, ["Sydney"]);
    assert.equal(readFeed(feed(position("1", "Sydney"), position("2", "Berlin")))!.length, 2);
    assert.deepEqual(readFeed(feed()), []);
  });

  it("refuses a page that isn't the feed", () => {
    assert.equal(readFeed("<!DOCTYPE html><title>Page Not Found</title>"), null);
  });
});

describe("personio fetchJobs", () => {
  it("places each office, joins the ad's sections and links to the job", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(String(url));
      if (String(url).endsWith("/xml?language=en"))
        return xml(feed(position("2879605", "Berlin", "<additionalOffices><office>Sydney</office></additionalOffices>")));
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.equal(requested[0], "https://acme.jobs.personio.com/xml?language=en");
    const [j] = res.jobs;
    assert.deepEqual([j!.city, j!.state, j!.country], ["Sydney", "New South Wales", "Australia"]);
    assert.equal(j!.applyUrl, "https://acme.jobs.personio.com/job/2879605?language=en");
    assert.equal(j!.updatedAt, "2026-11-06T17:10:47.000Z");
    assert.equal(
      j!.raw.description,
      "<h3>Your role</h3><p>Build <b>things</b> &amp; more</p>\n<h3>Your profile</h3><ul><li>Python</li></ul>",
    );
    assert.equal(res.companyName, "Acme Energy");
  });

  it("falls back to jobs.personio.de when the company isn't on .com", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(String(url));
      if (String(url) === "https://acme.jobs.personio.de/xml?language=en") return xml(feed(position("7", "Melbourne")));
      return new Response("<html>Page Not Found</html>", { status: 404, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(requested.slice(0, 2), [
      "https://acme.jobs.personio.com/xml?language=en",
      "https://acme.jobs.personio.de/xml?language=en",
    ]);
    assert.equal(res.jobs[0]!.applyUrl, "https://acme.jobs.personio.de/job/7?language=en");
  });

  it("says a company on neither domain isn't found, even when a page answers 200", async () => {
    globalThis.fetch = (async () =>
      new Response("<html>Page Not Found</html>", { headers: { "content-type": "text/html" } })) as typeof fetch;
    const res = await fetchJobs("nobody");
    assert.equal(res.ok, false);
    assert.match(res.ok ? "" : res.reason, /not found/);
  });

  it("marks a job remote only when every office says remote", async () => {
    globalThis.fetch = (async (url: string) =>
      String(url).includes("/xml")
        ? xml(
            feed(
              position("1", "Sydney (Remote)"),
              position("2", "Sydney", "<additionalOffices><office>Remote</office></additionalOffices>"),
            ),
          )
        : new Response("", { status: 404 })) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => j.metadata.workMode === "remote"),
      [true, false],
    );
  });
});
