import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { saysApplicationsClosed } from "../notAnOpening.js";
import { DAY_MS } from "../../../shared/time.js";

describe("saysApplicationsClosed", () => {
  const html = (text: string) => ({ content: `&lt;p&gt;${text}&lt;/p&gt;` }); // Greenhouse, escaped once more

  it("finds an ad that says applications are closed or the role is filled", () => {
    assert.equal(
      saysApplicationsClosed(html("Please note, our formal applications for Graduate opportunities are currently closed.")),
      true,
    );
    assert.equal(saysApplicationsClosed({ descriptionPlain: "This position has been filled. Thanks to all who applied." }), true);
    assert.equal(saysApplicationsClosed({ description: "<p>We are no longer accepting applications.</p>" }), true);
  });

  it("keeps open ads that mention filling or not accepting something else", () => {
    assert.equal(saysApplicationsClosed(html("Applications will be evaluated until the position has been filled.")), false);
    assert.equal(
      saysApplicationsClosed({
        descriptionPlain:
          "This job posting represents an open, active vacancy. We are not currently accepting applications from third party application services.",
      }),
      false,
    );
    assert.equal(
      saysApplicationsClosed({ descriptionPlain: "Applications close 15 December. Applications are reviewed as they arrive." }),
      false,
    );
    assert.equal(saysApplicationsClosed(null), false);
  });
});

describe("saysApplicationsClosed with a closing date", () => {
  const ad = (text: string) => ({ descriptionPlain: text });
  const yesterday = new Date(Date.now() - DAY_MS).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });

  for (const text of [
    "Applications close on Monday 12 October 2026. Please note that applicants will be expected to be available.",
    "Applications close: 30th November 2026",
    "Applications Close: 20 Nov 2026 or prior if ideal candidate selected",
    "Applications close: 28/09/2026, or prior if ideal candidate selected.",
    "Closing Date: Sunday 11:59pm, 29th November 2026",
    "Closing date: 11.59pm, 14 June 2026 (Sunday)",
    "We respond to all applicants who apply by the closing date.\nCLOSING DATE: 30 November 2026.",
    "Applications close end of day Friday 27th November, 2026.",
    "Applications close November 25, 2026.",
  ]) {
    it(`finds the passed date in "${text.slice(0, 60)}"`, () => assert.equal(saysApplicationsClosed(ad(text)), true));
  }

  for (const text of [
    `Applications close Monday ${yesterday}.`,
    "Applications close: 14 December 2999",
    "Applications close 15 December. Applications are reviewed as they arrive.",
    "Closing date: 31/02/2026",
    "Our team closes deals worth 12 November 2026 dollars.",
  ]) {
    it(`keeps "${text.slice(0, 60)}" open`, () => assert.equal(saysApplicationsClosed(ad(text)), false));
  }
});

describe("saysApplicationsClosed with the board's closing date", () => {
  it("finds a PageUp or Prosple closing date more than two days past", () => {
    assert.equal(saysApplicationsClosed({ closes: "2026-12-01T13:00:00Z" }), true);
    assert.equal(saysApplicationsClosed({ closes_at: "2026-11-02T00:00:00.000Z" }), true);
  });

  it("keeps a job closing later, just closed, or with no readable date", () => {
    assert.equal(saysApplicationsClosed({ closes: "2999-12-20T13:00:00Z" }), false);
    assert.equal(saysApplicationsClosed({ closes: new Date(Date.now() - DAY_MS).toISOString() }), false);
    assert.equal(saysApplicationsClosed({ closes: "soon", closes_at: null }), false);
  });
});
