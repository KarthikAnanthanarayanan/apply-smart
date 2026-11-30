import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchedFieldsChanged } from "../confirmProfile.js";
import { ConfirmedProfileSchema } from "../../services/resume/profile.js";

const PROFILE = { wanted_roles: ["Software Engineer", "Backend Engineer"], state: "New South Wales", level: "mid" as const };

describe("matchedFieldsChanged", () => {
  it("ignores role order, case and repeats", () => {
    assert.equal(
      matchedFieldsChanged(PROFILE, { ...PROFILE, wanted_roles: ["backend engineer", " Software Engineer", "Backend Engineer"] }),
      false,
    );
  });

  it("is a change when a role, the state or the level changes", () => {
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, wanted_roles: ["Software Engineer"] }), true);
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, state: "Victoria" }), true);
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, level: "senior" }), true);
  });

  it("is a change from a profile that was never confirmed", () => {
    assert.equal(matchedFieldsChanged({ wanted_roles: [], state: null, level: null } as never, PROFILE), true);
  });
});

describe("ConfirmedProfileSchema state", () => {
  const confirm = (state: string) =>
    ConfirmedProfileSchema.safeParse({ wanted_roles: ["Nurse"], city: null, state, level: "junior" });

  it("stores the full name for a code or name in any case", () => {
    for (const state of ["NSW", "nsw", "New South Wales", " new south wales "]) {
      assert.equal(confirm(state).data?.state, "New South Wales");
    }
    assert.equal(confirm("act").data?.state, "Australian Capital Territory");
  });

  it("rejects anything that isn't an Australian state or territory", () => {
    const result = confirm("Texas");
    assert.equal(result.success, false);
    assert.match(result.error!.issues[0]!.message, /isn't an Australian state or territory/);
  });
});
