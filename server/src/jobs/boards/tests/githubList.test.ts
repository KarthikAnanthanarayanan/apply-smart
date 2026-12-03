import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { clearRobotsCache } from "../../lists/politeFetch.js";
import { cleanText, listedPlace, parseActiveJson, parseReadmeTables, readListRoles, roleKey } from "../githubList.js";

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

describe("parseActiveJson", () => {
  it("reads each role's employer, title and place, cleaned, and nothing else", () => {
    const read = parseActiveJson(fixture("active.json"))!;
    assert.deepEqual(read.rows, [
      { company: "India Inc", title: "Marketing Intern", location: "Sydney" },
      { company: "Juliet & Co", title: "Finance Graduate", location: "Goulburn +1" },
      { company: "Kilo Ltd", title: "Operations Intern", location: "Vienna" },
      { company: "Lima Pty", title: "Old Intern", location: "Hobart" },
    ]);
    assert.equal(read.unparsed, 1); // the role with no employer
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
  it("reads the role tables by their headers, skipping the legend and the closed section", () => {
    const read = parseReadmeTables(fixture("html-table.md"));
    assert.deepEqual(read.rows, [
      { company: "India Inc", title: "Marketing Intern", location: "Sydney" },
      { company: "Juliet & Co", title: "Finance Graduate", location: "Goulburn +1" },
      { company: "Kilo Ltd", title: "Operations Intern", location: "Vienna" },
    ]);
    assert.equal(read.unparsed, 0);
    assert.doesNotMatch(JSON.stringify(read), /lists\.example|See est|Excel|Apply/);
  });

  it("finds no roles in a README whose tables have changed headers", () => {
    assert.deepEqual(parseReadmeTables(fixture("html-table.md").replaceAll("<th", "<td").replaceAll("</th>", "</td>")).rows, []);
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
  it("reads data/active.json from the repo and leaves out the roles README-Inactive.md lists", async () => {
    const requested: string[] = [];
    serve({ "data/active.json": fixture("active.json"), "README-Inactive.md": fixture("inactive.md") }, requested);
    const read = await readListRoles(REPO);
    assert.ok(read.ok);
    assert.equal(read.source, "active.json");
    assert.deepEqual(
      read.roles.map((r) => r.company),
      ["India Inc", "Juliet & Co", "Kilo Ltd"],
    );
    assert.equal(read.closed, 1);
    assert.ok(
      requested.every(
        (url) => url.startsWith(`https://raw.githubusercontent.com/${REPO}/`) || url === "https://raw.githubusercontent.com/robots.txt",
      ),
      "only the repo's files, and the host's robots.txt",
    );
  });

  it("falls back to the README when active.json is missing", async () => {
    serve({ "README.md": fixture("html-table.md") });
    const read = await readListRoles(REPO);
    assert.ok(read.ok);
    assert.equal(read.source, "README.md");
    assert.equal(read.roles.length, 3);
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

  it("refuses anything but an owner/name repo", async () => {
    serve({});
    assert.equal((await readListRoles("https://evil.example/x")).ok, false);
  });
});
