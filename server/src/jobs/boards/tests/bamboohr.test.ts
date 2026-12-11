import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../bamboohr.js";
import { settings } from "../../../shared/env.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.boardPageIntervalMs;
before(() => (settings.boardPageIntervalMs = 0));
after(() => (settings.boardPageIntervalMs = pageInterval));
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

function serve(listed: Record<string, unknown>[], details: Record<string, Record<string, unknown>>): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/careers/list") return json({ result: listed });
    const [, id] = path.match(/^\/careers\/(\w+)\/detail$/) ?? [];
    if (id && details[id]) {
      asked.push(id);
      return json({ result: { jobOpening: { description: `<p>${id}</p>`, location: details[id] } } });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return asked;
}

const job = (id: string, city: string, state: string | null = null, country: string | null = null) => ({
  id,
  jobOpeningName: "Front Office Agent",
  location: { city, state },
  atsLocation: { city: null, state: null, country, province: null },
});

describe("bamboohr placing a job its list names only by town", () => {
  it("drops a job its detail places in another country (Sandy Lane's St. James, Barbados)", async () => {
    serve([job("55", "St. James")], { "55": { city: "St. James", state: null, postalCode: "BB24024", addressCountry: "Barbados" } });
    const res = await fetchJobs("sandylane");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.country, null);
  });

  it("drops one in Accra's Airport West, not Melbourne's (Complete Farmer)", async () => {
    serve([job("36", "Airport West")], { "36": { city: "Airport West", state: null, postalCode: "00233", addressCountry: "Ghana" } });
    const res = await fetchJobs("completefarmer");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.country, null);
  });

  it("keeps one its detail places in Australia, with the detail's description", async () => {
    serve([job("60", "Riverstone")], { "60": { city: "Riverstone", state: null, postalCode: "2765", addressCountry: "Australia" } });
    const res = await fetchJobs("nwcc");
    assert.ok(res.ok);
    assert.deepEqual([res.jobs[0]!.city, res.jobs[0]!.state, res.jobs[0]!.country], ["Riverstone", "New South Wales", "Australia"]);
    assert.equal(res.jobs[0]!.raw.description, "<p>60</p>");
  });

  it("asks for no detail when the list gives the state or country", async () => {
    const asked = serve([job("1", "Hawthorne", "Queensland"), job("2", "Sydney", null, "Australia")], {
      "1": { addressCountry: "Australia" },
      "2": { addressCountry: "Australia" },
    });
    const res = await fetchJobs("peakssc");
    assert.ok(res.ok);
    assert.deepEqual(asked, []);
    assert.deepEqual(
      res.jobs.map((j) => j.country),
      ["Australia", "Australia"],
    );
  });

  it("reads the province when the ATS state is an empty string", async () => {
    serve(
      [
        {
          id: "7",
          jobOpeningName: "Ranger",
          location: { city: null, state: null },
          atsLocation: { city: null, state: "", province: "Western Australia", country: "Australia" },
        },
      ],
      {},
    );
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.state, "Western Australia");
  });
});
