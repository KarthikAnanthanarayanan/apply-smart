import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validationMessage } from "../../shared/errors.js";
import { confirmProfile, mapRolesToStandardTitles, matchedFieldsChanged, type ProfileStore, roleMappingDeps } from "../confirmProfile.js";
import { normaliseTitle } from "../../../../database/queries/titleSynonyms.js";
import { ConfirmedProfileSchema } from "../profile.js";

const PROFILE = { wanted_roles: ["Software Engineer", "Backend Engineer"], state: "New South Wales", level: "mid" as const };

describe("matchedFieldsChanged", () => {
  it("ignores role order, case and repeats", () => {
    assert.equal(
      matchedFieldsChanged(PROFILE, { ...PROFILE, wanted_roles: ["backend engineer", " Software Engineer", "Backend Engineer"] }),
      false,
    );
  });

  it("is a change when a role or the level changes, not the state", () => {
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, wanted_roles: ["Software Engineer"] }), true);
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, state: "Victoria" }), false);
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, level: "senior" }), true);
  });

  it("is a change from a profile that was never confirmed", () => {
    assert.equal(matchedFieldsChanged({ wanted_roles: [], state: null, level: null } as never, PROFILE), true);
  });
});

describe("ConfirmedProfileSchema state", () => {
  const confirm = (state: string) => ConfirmedProfileSchema.safeParse({ wanted_roles: ["Nurse"], city: null, state, level: "junior" });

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

describe("ConfirmedProfileSchema messages", () => {
  const messages = (input: unknown) => ConfirmedProfileSchema.safeParse(input).error!.issues.map((i) => i.message);

  it("names the field in every message", () => {
    assert.deepEqual(messages([1, 2]), ["The body must be a JSON object."]);
    assert.deepEqual(messages({ wanted_roles: [], city: "", state: "NSW", level: "boss" }), [
      "Choose at least 1 wanted role.",
      "city can't be empty; use null for none.",
      "level must be one of entry, junior, mid, senior, lead, executive.",
    ]);
    assert.deepEqual(messages({ wanted_roles: "Nurse", city: 3, state: 7, level: "mid" }), [
      "wanted_roles must be a list of roles.",
      "city must be text or null.",
      "state must be text.",
    ]);
  });
});

describe("mapRolesToStandardTitles", () => {
  // "nurse" is in title_synonyms, "zookeeper" was unmatched 30 days ago and "astronaut" yesterday, and similarity is
  // sure of "rn" only.
  const NOW = Date.parse("2026-12-01T00:00:00Z");
  function fakeDeps() {
    const calls = { similarity: [] as string[][], gemini: [] as string[][] };
    const deps: typeof roleMappingDeps = {
      lookupStandardTitleIds: async (titles) => new Map(titles.filter((t) => t === "nurse").map((t) => [t, ["s-nurse"]])),
      loadUnmatchedTitles: async (titles) =>
        new Map(
          titles.flatMap((t): [string, string][] =>
            t === "zookeeper" ? [[t, "2026-11-01T00:00:00Z"]] : t === "astronaut" ? [[t, "2026-11-30T00:00:00Z"]] : [],
          ),
        ),
      linkBySimilarity: async (titles) => {
        calls.similarity.push(titles);
        return {
          linked: new Map(titles.filter((t) => t === "rn").map((t) => [t, ["s-nurse"]])),
          uncertain: titles.filter((t) => t !== "rn"),
        };
      },
      classifyWithGemini: async (titles) => {
        calls.gemini.push(titles);
        return new Map(titles.filter((t) => t === "ward helper").map((t) => [t, ["s-assistant"]]));
      },
    };
    return { deps, calls };
  }

  it("links a role similarity is sure of without calling Gemini", async () => {
    const { deps, calls } = fakeDeps();
    const mapping = await mapRolesToStandardTitles(["Nurse", "RN"], [], deps, NOW);
    assert.deepEqual(
      [...mapping],
      [
        ["nurse", ["s-nurse"]],
        ["rn", ["s-nurse"]],
      ],
    );
    assert.deepEqual(calls.similarity, [["rn"]]);
    assert.deepEqual(calls.gemini, []);
  });

  it("sends the roles similarity isn't sure of to Gemini, and ones unmatched over a week ago straight to it", async () => {
    const { deps, calls } = fakeDeps();
    const mapping = await mapRolesToStandardTitles(["RN", "Ward Helper", "Zookeeper"], [], deps, NOW);
    assert.deepEqual(calls.similarity, [["rn", "ward helper"]]);
    assert.deepEqual(calls.gemini, [["ward helper", "zookeeper"]]);
    assert.deepEqual(
      [...mapping],
      [
        ["rn", ["s-nurse"]],
        ["ward helper", ["s-assistant"]],
      ],
    );
  });

  it("doesn't ask Gemini again about a role it found nothing for within the last week", async () => {
    const { deps, calls } = fakeDeps();
    const mapping = await mapRolesToStandardTitles(["Nurse", "Astronaut"], [], deps, NOW);
    assert.deepEqual(calls.gemini, []);
    assert.deepEqual(calls.similarity, []);
    assert.deepEqual([...mapping], [["nurse", ["s-nurse"]]]);
  });
});

describe("confirmProfile", () => {
  // A profile and its unacted matches, in memory. failClearAfterSave: the first clear once the new profile is saved
  // fails, as a request to Supabase can.
  function fakeStore(failClearAfterSave = false) {
    const db = {
      profile: { wanted_roles: ["Software Engineer"], state: "New South Wales", level: "mid" } as { wanted_roles: string[] },
      newMatches: ["old-1", "old-2"],
    };
    let fail = failClearAfterSave;
    const store: ProfileStore = {
      loadMatchedFields: async () => db.profile,
      loadParsedResume: async () => PARSED,
      saveProfile: async (_userId, profile) => {
        db.profile = profile;
      },
      clearMatches: async () => {
        if (fail && db.profile.wanted_roles[0] === "Accountant") {
          fail = false;
          throw new Error("Could not clear old matches: 503");
        }
        db.newMatches = [];
      },
      mapRoles: async (roles) => new Map(roles.map((role) => [normaliseTitle(role), ["s-1"]])),
    };
    return { db, store };
  }
  const ACCOUNTANT = { wanted_roles: ["Accountant"], city: null, state: "NSW", level: "mid" };
  const PARSED = {
    education: ["Bachelor of Accounting, UTS (2021)"],
    experience: [
      { title: "Graduate Accountant", company: "Hartley & Co", start: "Feb 2021", end: "Jan 2022", highlights: ["Prepared statements"] },
    ],
    projects: [],
  };

  it("saves the details the user confirmed, or the newest parse's when the body leaves them out", async () => {
    const { db, store } = fakeStore();
    await confirmProfile(async () => {}, "u1", ACCOUNTANT, store);
    assert.deepEqual(db.profile, { wanted_roles: ["Accountant"], city: null, state: "New South Wales", level: "mid", ...PARSED });

    const edited = { ...ACCOUNTANT, state: undefined, education: ["Bachelor of Accounting, UTS (2021)"], experience: [], projects: [] };
    await confirmProfile(async () => {}, "u1", edited, store);
    assert.deepEqual(db.profile, {
      wanted_roles: ["Accountant"],
      city: null,
      state: null,
      level: "mid",
      education: edited.education,
      experience: [],
      projects: [],
    });
  });

  it("clears unacted matches when the details change, so the jobs are rescored", async () => {
    const { db, store } = fakeStore();
    await confirmProfile(async () => {}, "u1", ACCOUNTANT, store);
    db.newMatches = ["scored-for-old-details"];
    await confirmProfile(async () => {}, "u1", { ...ACCOUNTANT, ...PARSED }, store);
    assert.deepEqual(db.newMatches, ["scored-for-old-details"]);
    await confirmProfile(
      async () => {},
      "u1",
      { ...ACCOUNTANT, ...PARSED, projects: [{ name: "", description: "Budget tool", tools: [] }] },
      store,
    );
    assert.deepEqual(db.newMatches, []);
  });

  it("clears the old roles' matches when the roles change", async () => {
    const { db, store } = fakeStore();
    const result = await confirmProfile(async () => {}, "u1", ACCOUNTANT, store);
    assert.equal(result.ok, true);
    assert.deepEqual(db.newMatches, []);
  });

  it("leaves no old matches when a confirm failed after saving the profile and is tried again", async () => {
    const { db, store } = fakeStore(true);
    await assert.rejects(
      confirmProfile(async () => {}, "u1", ACCOUNTANT, store),
      /503/,
    );
    // The retry finds the profile already saved, so it sees no change to clear for.
    assert.equal((await confirmProfile(async () => {}, "u1", ACCOUNTANT, store)).ok, true);
    assert.deepEqual(db.newMatches, []);
  });

  it("clears matches a scoring run for the old profile saved while the new one was being saved", async () => {
    const { db, store } = fakeStore();
    const save = store.saveProfile;
    store.saveProfile = async (userId, profile) => {
      db.newMatches.push("scored-for-old-profile");
      await save(userId, profile);
    };
    await confirmProfile(async () => {}, "u1", ACCOUNTANT, store);
    assert.deepEqual(db.newMatches, []);
  });

  it("queues scoring even when no role has a standard title, since jobs with the same title still match", async () => {
    const { store } = fakeStore();
    store.mapRoles = async () => new Map();
    const queued: string[] = [];
    const result = await confirmProfile(async (userId) => void queued.push(userId), "u1", ACCOUNTANT, store);
    assert.equal(result.ok, true);
    assert.deepEqual(queued, ["u1"]);
  });
});

describe("ConfirmedProfileSchema text", () => {
  const confirm = (overrides: object) =>
    ConfirmedProfileSchema.safeParse({ wanted_roles: ["Nurse"], city: "Sydney", state: "NSW", level: "mid", ...overrides });

  it("refuses NUL, other control characters and broken unicode, which the database can't store", () => {
    for (const bad of [
      { wanted_roles: ["Nur\u0000se"] },
      { city: "Syd\u0000ney" },
      { city: "Syd\u0007ney" },
      { wanted_roles: ["Nurse \ud800"] },
    ]) {
      const parsed = confirm(bad);
      assert.equal(parsed.success, false, JSON.stringify(bad));
      assert.match(validationMessage(parsed.error!), /control characters/);
    }
  });

  it("keeps a city to one line and 100 characters", () => {
    assert.equal(confirm({ city: "Surry\nHills" }).data?.city, "Surry Hills");
    assert.deepEqual(confirm({ wanted_roles: ["Nurse\tICU"] }).data?.wanted_roles, ["Nurse ICU"]);
    assert.equal(confirm({ city: "x".repeat(101) }).success, false);
    assert.equal(confirm({ wanted_roles: ["Café manager 👩‍🍳"] }).success, true);
  });
});
