import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobLocation } from "../jobLocation.js";

describe("jobLocation", () => {
  it("is the city with its state's code, or whichever of the two is known", () => {
    assert.equal(jobLocation("Sydney", "New South Wales", false), "Sydney NSW");
    assert.equal(jobLocation("Darwin", "Northern Territory", false), "Darwin NT");
    assert.equal(jobLocation(null, "Queensland", false), "Queensland");
    assert.equal(jobLocation("Cairns", null, false), "Cairns");
  });

  it("is null when nothing is known, blank or missing, so a card shows no location at all", () => {
    for (const [city, state] of [
      [null, null],
      ["", ""],
      ["  ", null],
      [null, " "],
    ] as const)
      assert.equal(jobLocation(city, state, false), null);
  });

  it("counts the other places a job is in", () => {
    assert.equal(jobLocation("Lismore", "New South Wales", false, 4), "Lismore NSW +4");
    assert.equal(jobLocation(null, null, false, 2), null);
  });

  it("shows a remote job's place, or says it's remote in Australia when it has none", () => {
    assert.equal(jobLocation("Sydney", "New South Wales", true), "Sydney NSW");
    assert.equal(jobLocation(null, null, true), "Remote (Australia)");
  });

  it("names a place once when city and state are the same", () => {
    assert.equal(jobLocation("Australian Capital Territory", "Australian Capital Territory", false), "Australian Capital Territory");
  });
});
