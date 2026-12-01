import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mapRolesToStandardTitles, matchedFieldsChanged, type RoleMappingDeps } from "./confirmProfile.js";
import { ConfirmedProfileSchema } from "./profile.js";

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
  function fakeDeps(unembeddedStandardTitles = 0) {
    const calls = { similarity: [] as string[][], gemini: [] as string[][] };
    const deps: RoleMappingDeps = {
      lookupStandardSynonyms: async (titles) => new Map(titles.filter((t) => t === "nurse").map((t) => [t, ["s-nurse"]])),
      loadUnmatchedTitles: async (titles) =>
        new Map(
          titles.flatMap((t): [string, string][] =>
            t === "zookeeper" ? [[t, "2026-11-01T00:00:00Z"]] : t === "astronaut" ? [[t, "2026-11-30T00:00:00Z"]] : [],
          ),
        ),
      countUnembeddedStandardTitles: async () => unembeddedStandardTitles,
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
    assert.deepEqual([...mapping], [["nurse", ["s-nurse"]], ["rn", ["s-nurse"]]]);
    assert.deepEqual(calls.similarity, [["rn"]]);
    assert.deepEqual(calls.gemini, []);
  });

  it("sends the roles similarity isn't sure of to Gemini, and ones unmatched over a week ago straight to it", async () => {
    const { deps, calls } = fakeDeps();
    const mapping = await mapRolesToStandardTitles(["RN", "Ward Helper", "Zookeeper"], [], deps, NOW);
    assert.deepEqual(calls.similarity, [["rn", "ward helper"]]);
    assert.deepEqual(calls.gemini, [["ward helper", "zookeeper"]]);
    assert.deepEqual([...mapping], [["rn", ["s-nurse"]], ["ward helper", ["s-assistant"]]]);
  });

  it("doesn't ask Gemini again about a role it found nothing for within the last week", async () => {
    const { deps, calls } = fakeDeps();
    const mapping = await mapRolesToStandardTitles(["Nurse", "Astronaut"], [], deps, NOW);
    assert.deepEqual(calls.gemini, []);
    assert.deepEqual(calls.similarity, []);
    assert.deepEqual([...mapping], [["nurse", ["s-nurse"]]]);
  });

  it("skips similarity while standard titles are still missing embeddings", async () => {
    const { deps, calls } = fakeDeps(3);
    const mapping = await mapRolesToStandardTitles(["RN", "Ward Helper"], [], deps, NOW);
    assert.deepEqual(calls.similarity, []);
    assert.deepEqual(calls.gemini, [["rn", "ward helper"]]);
    assert.deepEqual([...mapping], [["ward helper", ["s-assistant"]]]);
  });
});
