import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobLocation } from "../jobLocation.js";

describe("jobLocation", () => {
  it("joins the city and state that are known", () => {
    assert.equal(jobLocation("Sydney", "New South Wales", false), "Sydney, New South Wales");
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

  it("marks remote jobs, with or without a place", () => {
    assert.equal(jobLocation("Sydney", "New South Wales", true), "Sydney, New South Wales · remote");
    assert.equal(jobLocation(null, null, true), "Remote");
  });

  it("names a place once when city and state are the same", () => {
    assert.equal(jobLocation("Australian Capital Territory", "Australian Capital Territory", false), "Australian Capital Territory");
  });
});
