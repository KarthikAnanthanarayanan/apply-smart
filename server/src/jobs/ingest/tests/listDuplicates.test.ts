import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adKey, adTail, skipEmployerPostings, withoutEmployerPostings } from "../listDuplicates.js";

const row = (title: string, apply_url: string, company_name = "Acme") => ({
  title,
  city: "Sydney",
  state: "New South Wales",
  apply_url,
  company_name,
});

describe("adKey", () => {
  it("is the same for links to the same ad", () => {
    assert.equal(adKey("https://www.Acme.com/en-US/careers/123/?utm_source=x"), adKey("http://acme.com/careers/123"));
    assert.equal(adKey("https://job-boards.greenhouse.io/acme/jobs/1"), adKey("https://boards.greenhouse.io/acme/jobs/1"));
    assert.notEqual(adKey("https://acme.com/job?id=1"), adKey("https://acme.com/job?id=2"));
    assert.equal(adKey("not a url"), null);
  });

  it("tails a link by its id or last segment", () => {
    assert.equal(adTail("https://acme.com/job?gh_jid=77&utm=x"), "77");
    assert.equal(adTail("https://acme.com/careers/graduate-analyst/"), "graduate-analyst");
  });
});

describe("withoutEmployerPostings", () => {
  it("skips a list job that's the same ad, or the same employer, title and place, as an employer board's job", () => {
    const rows = [
      row("Marketing Intern", "https://www.acme.com/careers/1/"),
      row("Finance Intern", "https://acme.com/careers/2"),
      row("Data Intern", "https://acme.com/careers/3"),
    ];
    const { kept, skipped } = withoutEmployerPostings(rows, {
      applyUrls: ["https://acme.com/careers/1"],
      postings: [{ company_name: "ACME ", title: "Finance Intern", city: "Sydney", state: "New South Wales" }],
    });
    assert.deepEqual(
      kept.map((r) => r.title),
      ["Data Intern"],
    );
    assert.deepEqual(
      skipped.map((r) => r.title),
      ["Marketing Intern", "Finance Intern"],
    );
  });

  it("loads only the postings that could match, leaving the list's own board out", async () => {
    let asked: unknown[] = [];
    const { kept } = await skipEmployerPostings([row("Data Intern", "https://acme.com/careers/3")], async (...args) => {
      asked = args;
      return { applyUrls: [], postings: [] };
    });
    assert.deepEqual(asked, [["3"], ["Acme"], "github_list"]);
    assert.equal(kept.length, 1);
  });
});
