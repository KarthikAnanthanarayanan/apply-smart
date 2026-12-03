import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { clearRobotsCache } from "../../lists/politeFetch.js";
import {
  cleanText,
  listedPlace,
  listEntries,
  parseActiveJson,
  parseReadmeTables,
  postedFromAge,
  readListRoles,
  roleKey,
} from "../githubList.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/githubList/${name}`, import.meta.url), "utf8");
const REPO = "workopia/Australia-Graduate-Jobs";

const realFetch = globalThis.fetch;
beforeEach(clearRobotsCache);
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Serves each file of the repo by its path, or the status given for it; records every URL requested.
function serve(files: Record<string, string | number>, requested: string[] = []): void {
  globalThis.fetch = (async (url: string) => {
    requested.push(String(url));
    const file = Object.entries(files).find(([path]) => String(url).endsWith(`/HEAD/${path}`))?.[1] ?? 404;
    return typeof file === "number"
      ? new Response("", { status: file })
      : new Response(file, { headers: { "content-type": "text/plain" } });
  }) as typeof fetch;
}

const LISTED_AT = Date.parse("2026-12-03");

describe("parseActiveJson", () => {
  it("reads each role's id, employer, title and place, cleaned, and nothing else", () => {
    const read = parseActiveJson(fixture("active.json"))!;
    assert.deepEqual(read.rows, [
      { id: "a1", company: "India Inc", title: "Marketing Intern", location: "Sydney" },
      { id: "a2", company: "Juliet & Co", title: "Finance Graduate", location: "Goulburn +1" },
      { id: "a3", company: "Kilo Ltd", title: "Operations Intern", location: "Vienna" },
      { id: "a4", company: "Lima Pty", title: "Old Intern", location: "Hobart" },
      { id: "a5", company: "", title: "No employer", location: "Perth" },
    ]);
    assert.equal(read.unparsed, 0);
    assert.equal(read.asOf, Date.parse("2026-12-02T20:00:00Z"));
    assert.doesNotMatch(JSON.stringify(read), /lists\.example|70k|Writing/);
  });

  it("is null for a file that isn't the list's shape, so the README is read instead", () => {
    assert.equal(parseActiveJson("not json"), null);
    assert.equal(parseActiveJson(JSON.stringify({ jobs: [] })), null);
    assert.equal(parseActiveJson(JSON.stringify({ count: 3, jobs: { a: { company: "A", role: "B" } } })), null, "cut off");
    assert.equal(parseActiveJson(JSON.stringify({ jobs: { a: { name: "A", title: "B" } } })), null, "renamed fields");
  });
});

describe("parseReadmeTables", () => {
  it("reads each role's details by the table's headers, skipping the legend and the closed section", () => {
    const read = parseReadmeTables(fixture("html-table.md"), LISTED_AT);
    assert.deepEqual(read.rows, [
      {
        id: "a1",
        company: "India Inc",
        title: "Marketing Intern",
        location: "Sydney",
        link: "https://lists.example.com/jobs/a1",
        skills: ["Marketing", "Writing"],
        salary: null,
        postedAt: "2026-12-03T00:00:00.000Z",
      },
      {
        id: "a2",
        company: "Juliet & Co",
        title: "Finance Graduate",
        location: "Goulburn +1",
        link: "https://lists.example.com/jobs/a2",
        skills: ["Excel"],
        salary: "$82,000/yr",
        postedAt: "2026-11-30T00:00:00.000Z",
      },
      {
        id: "a6",
        company: "Juliet & Co", // "↳": the row above's company
        title: "Finance Intern",
        location: "Sydney",
        link: "https://lists.example.com/jobs/a6",
        skills: ["Excel", "Modelling"],
        salary: null, // the list's own estimate ("*")
        postedAt: "2026-12-02T00:00:00.000Z",
      },
      {
        id: "a3",
        company: "Kilo Ltd",
        title: "Operations Intern",
        location: "Vienna",
        link: "https://lists.example.com/jobs/a3",
        skills: ["Ops"],
        salary: null,
        postedAt: "2026-11-19T00:00:00.000Z",
      },
    ]);
    assert.equal(read.unparsed, 0);
  });

  it("finds no roles in a README whose tables have changed headers", () => {
    const changed = fixture("html-table.md").replaceAll("<th", "<td").replaceAll("</th>", "</td>");
    assert.deepEqual(parseReadmeTables(changed, LISTED_AT).rows, []);
  });
});

describe("postedFromAge", () => {
  it("counts back from the list's date", () => {
    assert.equal(postedFromAge("today", LISTED_AT), "2026-12-03T00:00:00.000Z");
    assert.equal(postedFromAge("5d", LISTED_AT), "2026-11-28T00:00:00.000Z");
    assert.equal(postedFromAge("2w", LISTED_AT), "2026-11-19T00:00:00.000Z");
    assert.equal(postedFromAge("", LISTED_AT), null);
    assert.equal(postedFromAge("soon", LISTED_AT), null);
  });
});

describe("cleanText", () => {
  it("strips scripts, tags, markdown, entities, emoji and control characters", () => {
    assert.equal(
      cleanText('<script>alert(1)</script><a href="x">Grad</a> **Analyst** 🚀 [link](http://x) &amp; Co\u0007'),
      "Grad Analyst link & Co",
    );
    assert.equal(cleanText("<img src=x onerror=alert(1)>Intern"), "Intern");
    assert.equal(cleanText("a <b"), "a");
  });
});

describe("roleKey", () => {
  it("is the same however the list writes the employer, title or place, and differs by place", () => {
    assert.equal(roleKey("Acme Pty Ltd", "Graduate  Engineer", "Sydney"), roleKey("ACME", "graduate engineer", "sydney"));
    assert.notEqual(roleKey("Acme", "Graduate Engineer", "Sydney"), roleKey("Acme", "Graduate Engineer", "Melbourne"));
  });
});

describe("listedPlace", () => {
  it("reads Australian places, and marks ones it doesn't know", () => {
    assert.deepEqual(listedPlace("Sydney", "India Inc"), { city: "Sydney", state: "New South Wales", placeKnown: true });
    assert.equal(listedPlace("Goulburn +1", "Juliet").state, "New South Wales");
    assert.deepEqual(listedPlace("Vienna", "Kilo"), { city: null, state: null, placeKnown: false });
    assert.deepEqual(listedPlace("Australia", "Kilo"), { city: null, state: null, placeKnown: true });
    assert.deepEqual(listedPlace(null, "Kilo"), { city: null, state: null, placeKnown: true });
    assert.equal(listedPlace("Malaga WA 6090", "Kilo").state, "Western Australia");
  });
});

describe("readListRoles", () => {
  it("reads every role in data/active.json, with the README's details for it, and only those two files", async () => {
    const requested: string[] = [];
    serve({ "data/active.json": fixture("active.json"), "README.md": fixture("html-table.md") }, requested);
    const read = await readListRoles(REPO);
    assert.ok(read.ok);
    assert.equal(read.source, "active.json");
    assert.deepEqual(
      read.roles.map((r) => [r.company, r.ids, r.link]),
      [
        ["India Inc", ["a1"], "https://lists.example.com/jobs/a1"],
        ["Juliet & Co", ["a2"], "https://lists.example.com/jobs/a2"],
        ["Kilo Ltd", ["a3"], "https://lists.example.com/jobs/a3"],
        ["Lima Pty", ["a4"], null], // not in the README: no details
        ["", ["a5"], null],
      ],
    );
    assert.deepEqual(read.roles[1]!.skills, ["Excel"]);
    assert.equal(read.roles[1]!.postedAt, "2026-11-29T00:00:00.000Z", "3 days before active.json's date");
    assert.deepEqual(
      requested.map((url) => new URL(url).pathname.split("/HEAD/")[1] ?? url).sort(),
      ["README.md", "data/active.json", "https://raw.githubusercontent.com/robots.txt"],
      "the repo's two files, and the host's robots.txt",
    );
  });

  it("keeps one role for a role listed twice, with both of its ids", async () => {
    const twice = JSON.stringify({
      count: 2,
      jobs: {
        x1: { company: "Acme", role: "Data Intern", location: "Perth" },
        x2: { company: "ACME", role: "data intern", location: "Perth" },
      },
    });
    serve({ "data/active.json": twice });
    const read = await readListRoles(REPO);
    assert.ok(read.ok);
    assert.deepEqual(
      read.roles.map((r) => r.ids),
      [["x1", "x2"]],
    );
  });

  it("falls back to the README when active.json is missing", async () => {
    serve({ "README.md": fixture("html-table.md") });
    const read = await readListRoles(REPO);
    assert.ok(read.ok);
    assert.equal(read.source, "README.md");
    assert.equal(read.roles.length, 4);
    assert.deepEqual(read.roles[2]!.ids, ["a6"]);
  });

  it("fails, without falling back, when GitHub errors: nothing is closed on a bad night", async () => {
    serve({ "data/active.json": 500, "README.md": fixture("html-table.md") });
    assert.equal((await readListRoles(REPO)).ok, false);
  });

  it("fails when neither file has roles: a format change never empties the list", async () => {
    serve({ "data/active.json": "{}", "README.md": "# Jobs\n\nMoved elsewhere." });
    const read = await readListRoles(REPO);
    assert.equal(read.ok, false);
  });

  it("fails, without guessing, when the README can't be read: tried again next night", async () => {
    serve({ "data/active.json": fixture("active.json"), "README.md": 403 });
    assert.equal((await readListRoles(REPO)).ok, false);
  });

  it("refuses anything but an owner/name repo", async () => {
    serve({});
    assert.equal((await readListRoles("https://evil.example/x")).ok, false);
  });
});

describe("listEntries", () => {
  it("counts every id in data/active.json, readable or not", async () => {
    const withBad = JSON.stringify({ count: 2, jobs: { a1: { company: "Acme", role: "Intern" }, a2: { company: "Acme" } } });
    serve({ "data/active.json": withBad });
    const listed = await listEntries(REPO);
    assert.ok(listed.ok);
    assert.deepEqual(
      listed.entries.map((e) => e.id),
      ["a1", "a2"],
    );
  });

  it("counts the README's rows when data/active.json is missing", async () => {
    serve({ "README.md": fixture("html-table.md") });
    const listed = await listEntries(REPO);
    assert.ok(listed.ok);
    assert.deepEqual(
      listed.entries.map((e) => e.id),
      ["a1", "a2", "a6", "a3"],
    );
  });
});
