import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { homeOf } from "../nearby.js";

describe("homeOf", () => {
  it("takes in every place within about an hour, across a state border too", () => {
    const sydney = homeOf({ city: "Sydney", state: "NSW", remote_only: false })!;
    assert.equal(sydney.state, "New South Wales");
    for (const place of ["Sydney|New South Wales", "Parramatta|New South Wales", "North Sydney|New South Wales"])
      assert.ok(sydney.places.includes(place), place);
    assert.ok(!sydney.places.includes("Newcastle|New South Wales"));
    assert.ok(homeOf({ city: "Albury", state: "NSW", remote_only: false })!.places.includes("Wodonga|Victoria"));
  });

  it("keeps a town it doesn't know as near only itself, and gives no home without a city or state", () => {
    assert.deepEqual(homeOf({ city: "Smallville", state: "VIC", remote_only: false }), {
      state: "Victoria",
      places: ["Smallville|Victoria"],
      remoteOnly: false,
    });
    assert.equal(homeOf({ city: null, state: null, remote_only: false }), null);
    assert.equal(homeOf(undefined), null);
    assert.deepEqual(homeOf({ city: null, state: null, remote_only: true }), { state: null, places: [], remoteOnly: true });
    assert.deepEqual(homeOf({ city: null, state: "QLD", remote_only: false }), { state: "Queensland", places: [], remoteOnly: false });
  });
});
