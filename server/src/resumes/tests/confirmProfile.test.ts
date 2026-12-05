import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validationMessage } from "../../shared/errors.js";
import { confirmProfile, matchedFieldsChanged, type ProfileStore, type ScoringQueue } from "../confirmProfile.js";
import { ConfirmedProfileSchema } from "../profile.js";

const PROFILE = { wanted_roles: ["Software Engineer", "Backend Engineer"], level: "mid" as const };

describe("matchedFieldsChanged", () => {
  it("ignores role order, case and repeats", () => {
    assert.equal(
      matchedFieldsChanged(PROFILE, { ...PROFILE, wanted_roles: ["backend engineer", " Software Engineer", "Backend Engineer"] }),
      false,
    );
  });

  it("is a change when a role or the level changes", () => {
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, wanted_roles: ["Software Engineer"] }), true);
    assert.equal(matchedFieldsChanged(PROFILE, { ...PROFILE, level: "senior" }), true);
  });

  it("is a change from a profile that was never confirmed", () => {
    assert.equal(matchedFieldsChanged({ wanted_roles: [], level: null } as never, PROFILE), true);
  });

  it("ignores edits that only add, remove or move whitespace in the details", () => {
    const details = {
      education: [{ qualification: "Bachelor of Accounting", institution: "UTS", graduation_year: 2021, completed: true }],
      experience: [{ title: "Graduate Accountant", company: "Hartley & Co", start: null, end: null, highlights: ["Prepared statements"] }],
      projects: [],
    };
    const spaced = {
      education: [{ qualification: "  Bachelor of  Accounting", institution: "\tUTS ", graduation_year: 2021, completed: true }],
      experience: [
        { title: "Graduate Accountant ", company: " Hartley  & Co", start: null, end: null, highlights: ["Prepared\nstatements"] },
      ],
      projects: [],
    };
    assert.equal(matchedFieldsChanged({ ...PROFILE, ...details }, { ...PROFILE, ...spaced }), false);
    assert.equal(
      matchedFieldsChanged(
        { ...PROFILE, ...details },
        { ...PROFILE, ...details, education: [{ ...details.education[0]!, qualification: "Master of Accounting" }] },
      ),
      true,
    );
  });
});

describe("ConfirmedProfileSchema messages", () => {
  const messages = (input: unknown) => ConfirmedProfileSchema.safeParse(input).error!.issues.map((i) => i.message);

  it("names the field in every message", () => {
    assert.deepEqual(messages([1, 2]), ["The body must be a JSON object."]);
    assert.deepEqual(messages({ wanted_roles: [], level: "boss" }), [
      "Choose at least 1 wanted role.",
      "level must be one of entry, mid, senior.",
    ]);
    assert.deepEqual(messages({ wanted_roles: "Nurse", level: "mid" }), ["wanted_roles must be a list of roles."]);
  });
});

describe("confirmProfile", () => {
  const PARSED = {
    education: [{ qualification: "Bachelor of Accounting", institution: "UTS", graduation_year: 2021, completed: true }],
    experience: [
      { title: "Graduate Accountant", company: "Hartley & Co", start: "2021-02", end: "2022-01", highlights: ["Prepared statements"] },
    ],
    projects: [],
  };
  const ACCOUNTANT = { wanted_roles: ["Accountant"], level: "mid" as const, ...PARSED };
  const SAVED = ACCOUNTANT;

  // A profile in memory. lastRunFailed: the user's newest scoring job failed; prepared: what preparing scoring found.
  function fakeStore(
    saved: object | null = { ...SAVED, profile_hash: "h" },
    lastRunFailed = false,
    prepared: { changed: boolean; errors: string[] } = { changed: false, errors: [] },
  ) {
    const db = { profile: saved as Record<string, unknown> | null };
    const preparedWith: { profile: unknown; saved: unknown }[] = [];
    const store: ProfileStore = {
      loadMatchedFields: async () => db.profile,
      loadParsedResume: async () => PARSED,
      saveProfile: async (_userId, profile) => {
        db.profile = { ...db.profile, ...profile };
      },
      prepareScoring: async (_userId, profile, before) => {
        preparedWith.push({ profile: structuredClone(profile), saved: before });
        return prepared;
      },
    };
    const queued: { userId: string }[] = [];
    const queue: ScoringQueue = { queue: async (userId) => void queued.push({ userId }), lastRunFailed: async () => lastRunFailed };
    return { db, store, queued, queue, preparedWith };
  }

  it("saves the details the user confirmed, or the newest parse's when the body leaves them out", async () => {
    const { db, store, queue } = fakeStore(null);
    const { education: _e, experience: _x, projects: _p, ...withoutDetails } = ACCOUNTANT;
    await confirmProfile(queue, "u1", withoutDetails, store);
    assert.deepEqual(db.profile, SAVED);

    const edited = { ...ACCOUNTANT, experience: [], projects: [] };
    await confirmProfile(queue, "u1", edited, store);
    assert.deepEqual(db.profile, { ...SAVED, experience: [], projects: [] });
  });

  it("reads a level saved before there were three", async () => {
    const { db, store, queue } = fakeStore(null);
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, level: "junior" }, store);
    assert.equal(db.profile!.level, "entry");
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, level: "executive" }, store);
    assert.equal(db.profile!.level, "senior");
  });

  it("queues scoring on the user's first confirm", async () => {
    for (const saved of [null, { wanted_roles: [], level: null }]) {
      const { store, queued, queue } = fakeStore(saved);
      await confirmProfile(queue, "u1", ACCOUNTANT, store);
      assert.deepEqual(queued, [{ userId: "u1" }]);
    }
  });

  it("ignores a city or state an older client still sends: no change, nothing queued", async () => {
    const { db, store, queued, queue } = fakeStore();
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, city: "Parramatta", state: "VIC" }, store);
    assert.deepEqual(queued, []);
    assert.equal(db.profile!.profile_hash, "h");
  });

  it("queues nothing for an edit that only moves whitespace", async () => {
    const { db, store, queued, queue } = fakeStore();
    const spaced = { ...ACCOUNTANT, education: [{ ...PARSED.education[0]!, institution: "  UTS " }] };
    await confirmProfile(queue, "u1", spaced, store);
    assert.deepEqual(queued, []);
    assert.equal(db.profile!.profile_hash, "h");
  });

  it("queues scoring on a save with no change when the last run failed", async () => {
    const { store, queued, queue } = fakeStore(undefined, true);
    await confirmProfile(queue, "u1", ACCOUNTANT, store);
    assert.deepEqual(queued, [{ userId: "u1" }]);
  });

  it("queues one run for an added role, which rescores the whole list", async () => {
    const { db, store, queued, queue } = fakeStore();
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, wanted_roles: ["Accountant", "Bookkeeper"] }, store);
    assert.deepEqual(queued, [{ userId: "u1" }]);
    assert.equal(db.profile!.profile_hash, "h");
  });

  it("queues one run for a removed role, and again when it's added back", async () => {
    const { store, queued, queue } = fakeStore({ ...SAVED, wanted_roles: ["Accountant", "Nurse"], profile_hash: "h" });
    await confirmProfile(queue, "u1", ACCOUNTANT, store);
    assert.deepEqual(queued, [{ userId: "u1" }]);
    await confirmProfile(queue, "u1", { ...ACCOUNTANT, wanted_roles: ["Accountant", "Nurse"] }, store);
    assert.deepEqual(queued, [{ userId: "u1" }, { userId: "u1" }]);
  });

  it("queues a run when the experience, education, projects or level changes", async () => {
    for (const edited of [
      { ...ACCOUNTANT, experience: [{ ...PARSED.experience[0]!, highlights: ["Prepared statements", "Ran payroll"] }] },
      { ...ACCOUNTANT, education: [{ ...PARSED.education[0]!, qualification: "Master of Accounting" }] },
      { ...ACCOUNTANT, education: [] },
      { ...ACCOUNTANT, projects: [{ name: "Budget app", description: "A household budget tracker", tools: ["Excel"] }] },
      { ...ACCOUNTANT, level: "senior" as const },
    ]) {
      const { db, store, queued, queue } = fakeStore();
      await confirmProfile(queue, "u1", edited, store);
      assert.equal(db.profile!.profile_hash, "h");
      assert.deepEqual(queued, [{ userId: "u1" }]);
    }
  });

  it("prepares scoring with the confirmed profile, its details filled in, and what was saved before, before queueing", async () => {
    const before = { ...SAVED, profile_hash: "h", role_summaries: ["Role: accountant."] };
    const { store, queued, queue, preparedWith } = fakeStore(before);
    const { education: _e, experience: _x, projects: _p, ...withoutDetails } = ACCOUNTANT;
    const result = await confirmProfile(queue, "u1", { ...withoutDetails, wanted_roles: ["Accountant", " Astronaut"] }, store);
    assert.deepEqual(result, { ok: true, unmappedRoles: [], errors: [] });
    assert.deepEqual(preparedWith, [{ profile: { ...ACCOUNTANT, wanted_roles: ["Accountant", "Astronaut"] }, saved: before }]);
    assert.deepEqual(queued, [{ userId: "u1" }]);
  });

  it("queues a run when preparing made a new summary or profile embedding, though nothing the user sees changed", async () => {
    const { store, queued, queue } = fakeStore(undefined, false, { changed: true, errors: [] });
    await confirmProfile(queue, "u1", ACCOUNTANT, store);
    assert.deepEqual(queued, [{ userId: "u1" }]);
  });

  it("passes on what couldn't be embedded, and still queues the run", async () => {
    const { store, queued, queue } = fakeStore(null, false, { changed: false, errors: ["embedding their role summaries failed: quota"] });
    const result = await confirmProfile(queue, "u1", ACCOUNTANT, store);
    assert.deepEqual(result, { ok: true, unmappedRoles: [], errors: ["embedding their role summaries failed: quota"] });
    assert.deepEqual(queued, [{ userId: "u1" }]);
  });
});

describe("ConfirmedProfileSchema text", () => {
  const confirm = (overrides: object) => ConfirmedProfileSchema.safeParse({ wanted_roles: ["Nurse"], level: "mid", ...overrides });

  it("refuses NUL, other control characters and broken unicode, which the database can't store", () => {
    for (const bad of [{ wanted_roles: ["Nur\u0000se"] }, { wanted_roles: ["Nur\u0007se"] }, { wanted_roles: ["Nurse \ud800"] }]) {
      const parsed = confirm(bad);
      assert.equal(parsed.success, false, JSON.stringify(bad));
      assert.match(validationMessage(parsed.error!), /control characters/);
    }
  });

  it("keeps a role to one line and 100 characters", () => {
    assert.deepEqual(confirm({ wanted_roles: ["Nurse\tICU"] }).data?.wanted_roles, ["Nurse ICU"]);
    assert.equal(confirm({ wanted_roles: ["x".repeat(101)] }).success, false);
    assert.equal(confirm({ wanted_roles: ["Café manager 👩‍🍳"] }).success, true);
  });
});
