import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mayLoad, needsJavaScript } from "../render.js";

describe("needsJavaScript", () => {
  it("is true for a page that says it needs JavaScript, or has scripts and almost no text", () => {
    assert.equal(needsJavaScript("<noscript>JavaScript is disabled. Please enable it.</noscript><div id=app></div>"), true);
    assert.equal(needsJavaScript("<p>You need to enable JavaScript to run this app.</p>"), true);
    assert.equal(needsJavaScript('<div id="root"></div><script src="/app.js"></script>'), true);
  });

  it("is false for a page with its content in it", () => {
    const ad = `<h1>Graduate Analyst</h1><p>${"Join our team of analysts in Sydney. ".repeat(12)}</p><script src="/a.js"></script>`;
    assert.equal(needsJavaScript(ad), false);
    assert.equal(needsJavaScript("<p>Short page, no scripts.</p>"), false);
  });

  it("is true for a Dayforce job list, whose jobs are always drawn by script, but not for its ads", () => {
    const page = `<h1>Search jobs</h1><p>${"About us. ".repeat(60)}</p><script src="/app.js"></script>`;
    assert.equal(needsJavaScript(page, "https://jobs.dayforcehcm.com/en-AU/venuesnsw/CANDIDATEPORTAL"), true);
    assert.equal(needsJavaScript(page, "https://jobs.dayforcehcm.com/en-AU/venuesnsw/CANDIDATEPORTAL/jobs/2496"), false);
    assert.equal(needsJavaScript(page, "https://www.venuesnsw.com/careers"), false);
  });
});

describe("mayLoad", () => {
  it("loads the page, its scripts and their data calls, nothing else", () => {
    for (const type of ["document", "script", "xhr", "fetch"]) assert.equal(mayLoad(type), true);
    for (const type of ["image", "font", "media", "stylesheet", "websocket", "other"]) assert.equal(mayLoad(type), false);
  });
});
