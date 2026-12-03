import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validationMessage } from "../../shared/errors.js";
import {
  confirmProfile,
  mapRolesToStandardTitles,
  matchedFieldsChanged,
  profileHash,
  type ProfileStore,
  RESCORE_DEBOUNCE_SECONDS,
  roleMappingDeps,
} from "../confirmProfile.js";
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

  it("is a change when the level changes, not a role or the state", () => {
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, wanted_roles: ["Software Engineer"] }), false);
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, state: "Victoria" }), false);
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, level: "senior" }), true);
  });

  it("is a change from a profile that was never confirmed", () => {
    assert.equal(matchedFieldsChanged({ wanted_roles: [], state: null, level: null } as never, PROFILE), true);
  });

  it("ignores edits that only add, remove or move whitespace in the details", () => {
    const details = {
      education: ["Bachelor of Accounting, UTS (2021)"],
      experience: [{ title: "Graduate Accountant", company: "Hartley & Co", start: null, end: null, highlights: ["Prepared statements"] }],
      projects: [],
    };
    const spaced = {
      education: ["  Bachelor of  Accounting,\tUTS (2021) "],
      experience: [
        { title: "Graduate Accountant ", company: " Hartley  & Co", start: null, end: null, highlights: ["Prepared\nstatements"] },
      ],
      projects: [],
    };
    assert.equal(matchedFieldsChanged({ ...PROFILE, ...details }, { ...PROFILE, ...spaced }), false);
    assert.equal(profileHash({ ...PROFILE, ...details }), profileHash({ ...PROFILE, ...spaced }));
    assert.equal(
      matchedFieldsChanged({ ...PROFILE, ...details }, { ...PROFILE, ...details, education: ["Master of Accounting, UTS (2021)"] }),
      true,
    );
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
  const PARSED = {
    education: ["Bachelor of Accounting, UTS (2021)"],
    experience: [
      { title: "Graduate Accountant", company: "Hartley & Co", start: "Feb 2021", end: "Jan 2022", highlights: ["Prepared statements"] },
    ],
    projects: [],
  };
  const ACCOUNTANT = { wanted_roles: ["Accountant"], city: null, state: "NSW", level: "mid" as const, ...PARSED };
  const SAVED = { ...ACCOUNTANT, state: "New South Wales" };

  // A profile and its matches in memory. Each match has the user's title that found it and whether it was applied to;
  // reaches says which of the user's titles are at least the cut-off similar to a job's title: the "auditor" job's
  // title is close enough to "accountant" too.
  // failRemoveAfterSave: the first removal once the new profile is saved fails, as a request to Supabase can.
  function fakeStore(saved: object | null = { ...SAVED, profile_hash: "h", last_scoring_ok: true }, failRemoveAfterSave = false) {
    const reaches: Record<string, string[]> = { auditor: ["auditor", "accountant"] };
    const db = {
      profile: saved as Record<string, unknown> | null,
      matches: [] as { job: string; title: string; applied: boolean }[],
      removals: [] as { removed: string[]; remaining: string[]; cutoff: number }[],
      embedded: [] as string[][],
    };
    let fail = failRemoveAfterSave;
    let savedOnce = false;
    const store: ProfileStore = {
      loadMatchedFields: async () => db.profile,
      loadParsedResume: async () => PARSED,
      saveProfile: async (_userId, profile) => {
        db.profile = { ...db.profile, ...profile };
        savedOnce = true;
      },
      removeTitleMatches: async (_userId, removed, remaining, cutoff) => {
        if (fail && savedOnce) {
          fail = false;
          throw new Error("Could not remove the removed titles' matches: 503");
        }
        db.removals.push({ removed, remaining, cutoff });
        db.matches = db.matches.flatMap((m) => {
          if (m.applied || !removed.includes(m.title)) return [m];
          const keptBy = remaining.find((title) => reaches[m.job]?.includes(title));
          return keptBy ? [{ ...m, title: keptBy }] : [];
        });
      },
      embedTitles: async (titles) => {
        db.embedded.push(titles);
        return new Set(titles.filter((title) => title !== "astronaut"));
      },
    };
    const queued: { userId: string; delay?: number }[] = [];
    const queue = async (userId: string, delay?: number) => void queued.push(delay === undefined ? { userId } : { userId, delay });
    return { db, store, queued, queue };
  }

  it("saves the details the user confirmed, or the newest parse's when the body leaves them out", async () => {
    const { db, store, queue } = fakeStore(null);
    const { education: _e, experience: _x, projects: _p, ...withoutDetails } = ACCOUNTANT;
    await confirmProfile(queue, "u1", withoutDetails, store);
    assert.deepEqual(db.profile, { ...SAVED, profile_hash: profileHash(SAVED) });

    const edited = { ...ACCOUNTANT, state: undefined, experience: [], projects: [] };
    await confirmProfile(queue, "u1", edited, store);
    assert.deepEqual(
      { ...db.profile, profile_hash: undefined },
      { ...SAVED, state: null, experience: [], projects: [], profile_hash: undefined },
    );
  });

  it("queues scoring on the user's first confirm", async () => {
    for (const saved of [null, { wanted_roles: [], city: null, state: null, level: null }]) {
      const { store, queued, queue } = fakeStore(saved);
      await confirmProfile(queue, "u1", ACCOUNTANT, store);
      assert.deepEqual(queued, [{ userId: "u1" }]);
    }
  });

  it("neither clears nor queues when only the city or state changes", async () => {
    const { db, store, queued, queue } = fakeStore();
    db.matches = [{ job: "j1", title: "accountant", applied: false }];
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, city: "Parramatta", state: "VIC" }, store);
    assert.deepEqual(queued, []);
    assert.deepEqual(db.removals, []);
    assert.equal(db.matches.length, 1);
    assert.equal(db.profile!.profile_hash, "h");
  });

  it("neither queues nor marks matches stale for an edit that only moves whitespace", async () => {
    const { db, store, queued, queue } = fakeStore();
    const spaced = { ...ACCOUNTANT, education: ["  Bachelor of Accounting,  UTS (2021)"] };
    await confirmProfile(queue, "u1", spaced, store);
    assert.deepEqual(queued, []);
    assert.equal(db.profile!.profile_hash, "h");
  });

  it("queues scoring on a save with no change when the last run didn't finish", async () => {
    for (const lastScoringOk of [false, null]) {
      const { store, queued, queue } = fakeStore({ ...SAVED, profile_hash: "h", last_scoring_ok: lastScoringOk });
      await confirmProfile(queue, "u1", ACCOUNTANT, store);
      assert.deepEqual(queued, [{ userId: "u1" }]);
    }
  });

  it("keeps every match, embeds an added role and queues a run for it, which grades only jobs without a match", async () => {
    const { db, store, queued, queue } = fakeStore();
    db.matches = [{ job: "j1", title: "accountant", applied: false }];
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, wanted_roles: ["Accountant", "Bookkeeper"] }, store);
    assert.deepEqual(db.embedded, [["accountant", "bookkeeper"]]);
    assert.deepEqual(queued, [{ userId: "u1" }]);
    assert.deepEqual(db.removals, []);
    assert.deepEqual(db.matches, [{ job: "j1", title: "accountant", applied: false }]);
    assert.equal(db.profile!.profile_hash, "h");
  });

  it("deletes only a removed role's matches, keeping applied ones and moving those a remaining role reaches, without queueing", async () => {
    const { db, store, queued, queue } = fakeStore({
      ...SAVED,
      wanted_roles: ["Accountant", "Nurse", "Auditor"],
      profile_hash: "h",
      last_scoring_ok: true,
    });
    db.matches = [
      { job: "nurse", title: "nurse", applied: false },
      { job: "nurse-applied", title: "nurse", applied: true },
      { job: "auditor", title: "auditor", applied: false },
      { job: "accountant", title: "accountant", applied: false },
    ];
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, wanted_roles: ["Accountant"] }, store);
    assert.deepEqual(queued, []);
    assert.deepEqual(db.removals[0], { removed: ["nurse", "auditor"], remaining: ["accountant"], cutoff: 0.75 });
    assert.deepEqual(
      db.matches.map((m) => [m.job, m.title]),
      [
        ["nurse-applied", "nurse"],
        ["auditor", "accountant"],
        ["accountant", "accountant"],
      ],
    );
  });

  it("removes a role's matches, then queues once, when one save removes a role and adds another", async () => {
    const { db, store, queued, queue } = fakeStore({
      ...SAVED,
      wanted_roles: ["Accountant", "Nurse"],
      profile_hash: "h",
      last_scoring_ok: true,
    });
    db.matches = [{ job: "nurse", title: "nurse", applied: false }];
    const order: string[] = [];
    const remove = store.removeTitleMatches;
    store.removeTitleMatches = async (...args) => {
      order.push("remove");
      return remove(...args);
    };
    await confirmProfile(
      async (userId, delay) => {
        order.push("queue");
        await queue(userId, delay);
      },
      "u1",
      { ...ACCOUNTANT, wanted_roles: ["Accountant", "Midwife"] },
      store,
    );
    assert.deepEqual(db.matches, []);
    assert.deepEqual(queued, [{ userId: "u1" }]);
    assert.equal(order.at(-1), "queue");
    assert.equal(order.filter((step) => step === "queue").length, 1);
  });

  it("queues a run for a role removed and added back, whose jobs have no match left to skip", async () => {
    const { db, store, queued, queue } = fakeStore({
      ...SAVED,
      wanted_roles: ["Accountant", "Nurse"],
      profile_hash: "h",
      last_scoring_ok: true,
    });
    db.matches = [{ job: "nurse", title: "nurse", applied: false }];
    await confirmProfile(queue, "u1", ACCOUNTANT, store);
    assert.deepEqual(db.matches, []);
    assert.deepEqual(queued, []);
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, wanted_roles: ["Accountant", "Nurse"] }, store);
    assert.deepEqual(queued, [{ userId: "u1" }]);
  });

  it("removes a removed role's matches that a scoring run saved while the profile was being saved", async () => {
    const { db, store, queue } = fakeStore({ ...SAVED, wanted_roles: ["Accountant", "Nurse"], profile_hash: "h", last_scoring_ok: true });
    const save = store.saveProfile;
    store.saveProfile = async (userId, profile) => {
      db.matches.push({ job: "nurse", title: "nurse", applied: false });
      await save(userId, profile);
    };
    await confirmProfile(queue, "u1", ACCOUNTANT, store);
    assert.deepEqual(db.matches, []);
  });

  it("leaves no removed role's matches when a confirm failed after saving the profile and is tried again", async () => {
    const { db, store, queue } = fakeStore(
      { ...SAVED, wanted_roles: ["Accountant", "Nurse"], profile_hash: "h", last_scoring_ok: true },
      true,
    );
    db.matches = [{ job: "nurse", title: "nurse", applied: false }];
    await assert.rejects(confirmProfile(queue, "u1", ACCOUNTANT, store), /503/);
    // The retry finds the role already removed, so it sees nothing to remove.
    assert.equal((await confirmProfile(queue, "u1", ACCOUNTANT, store)).ok, true);
    assert.deepEqual(db.matches, []);
  });

  it("keeps matches, marks them stale with a new hash and queues a re-score after a pause when the experience changes", async () => {
    const { db, store, queued, queue } = fakeStore();
    db.matches = [{ job: "j1", title: "accountant", applied: false }];
    const edited = { ...ACCOUNTANT, experience: [{ ...PARSED.experience[0]!, highlights: ["Prepared statements", "Ran payroll"] }] };
    await confirmProfile(queue, "u1", edited, store);
    assert.equal(db.matches.length, 1);
    assert.deepEqual(db.removals, []);
    assert.notEqual(db.profile!.profile_hash, "h");
    assert.equal(db.profile!.profile_hash, profileHash({ ...edited, state: "New South Wales" } as never));
    assert.deepEqual(queued, [{ userId: "u1", delay: RESCORE_DEBOUNCE_SECONDS }]);
  });

  it("marks matches stale when the level changes", async () => {
    const { db, store, queued, queue } = fakeStore();
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, level: "senior" }, store);
    assert.notEqual(db.profile!.profile_hash, "h");
    assert.deepEqual(queued, [{ userId: "u1", delay: RESCORE_DEBOUNCE_SECONDS }]);
  });

  it("names a role that couldn't be embedded and still queues scoring, whose run tries embedding it again", async () => {
    const { store, queued, queue } = fakeStore(null);
    const result = await confirmProfile(queue, "u1", { ...ACCOUNTANT, wanted_roles: ["Accountant", " Astronaut"] }, store);
    assert.deepEqual(result, { ok: true, unmappedRoles: ["Astronaut"], errors: [] });
    assert.deepEqual(queued, [{ userId: "u1" }]);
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
