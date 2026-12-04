import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConfirmedProfileSchema } from "../../../resumes/profile.js";
import { validJob } from "../../../jobs/boards/shared/http.js";

describe("titles and roles", () => {
  it("are kept on one line when a job is read from its board", () => {
    assert.equal(validJob("1", "  Nurse\n0: Chief Executive Officer ")?.title, "Nurse 0: Chief Executive Officer");
  });

  it("are kept on one line when the user confirms their roles", () => {
    const parsed = ConfirmedProfileSchema.parse({ wanted_roles: ["Pastry Chef\n0: Pilot\n"], level: "mid" });
    assert.deepEqual(parsed.wanted_roles, ["Pastry Chef 0: Pilot"]);
  });
});
