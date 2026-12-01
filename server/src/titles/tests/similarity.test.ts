import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Neighbour } from "../../../../database/queries/standardTitles.js";
import { decideLink, linkBySimilarity, similarityDeps } from "../similarity.js";

const THRESHOLDS = { minSimilarity: 0.8, minMargin: 0.03 };
const n = (standard_title_id: string, similarity: number): Neighbour => ({ standard_title_id, similarity });

describe("decideLink", () => {
  it("links a title whose closest standard title is similar and clearly ahead", () => {
    assert.deepEqual(decideLink([n("developer", 0.9), n("tester", 0.7)], THRESHOLDS), ["developer"]);
  });

  it("defers a title whose closest standard title isn't similar enough", () => {
    assert.equal(decideLink([n("developer", 0.79), n("tester", 0.5)], THRESHOLDS), null);
  });

  it("defers a title with two close candidates", () => {
    assert.equal(decideLink([n("developer", 0.9), n("programmer", 0.88)], THRESHOLDS), null);
  });

  it("defers a title with no neighbours", () => {
    assert.equal(decideLink([], THRESHOLDS), null);
  });

  it("ranks the confident ones by similarity, whatever order they come in", () => {
    assert.deepEqual(
      decideLink([n("c", 0.81), n("a", 0.95), n("d", 0.6), n("b", 0.9)], THRESHOLDS),
      ["a", "b", "c"],
    );
  });
});

describe("linkBySimilarity", () => {
  function deps(nearest: Record<string, Neighbour[]>) {
    const saved: Record<string, string | number>[] = [];
    const recorded: number[] = []; // rows saved when recordLinked was called
    const embedded: string[][] = [];
    const fake: typeof similarityDeps = {
      embedTitles: async (titles) => {
        embedded.push(titles);
        return { embedded: titles.length, errors: [], quotaReached: false };
      },
      nearest: async (titles) => new Map(titles.flatMap((t) => (nearest[t] ? [[t, nearest[t]]] : []))),
      save: async (rows) => {
        saved.push(...rows);
        return null;
      },
      recordLinked: async () => {
        recorded.push(saved.length);
      },
    };
    return { fake, saved, embedded, recorded };
  }

  it("links confident titles, saves them with ranks, and defers the uncertain ones", async () => {
    const { fake, saved, embedded, recorded } = deps({
      "backend engineer": [n("software developer", 0.92), n("web developer", 0.85), n("tester", 0.6)],
      "talent community": [n("recruiter", 0.62), n("hr officer", 0.6)],
      "solutions engineer": [n("sales engineer", 0.86), n("software developer", 0.85)],
    });
    const errors: string[] = [];
    const { linked, uncertain } = await linkBySimilarity(
      ["backend engineer", "talent community", "solutions engineer", "never embedded"],
      errors,
      fake,
      THRESHOLDS,
    );
    assert.deepEqual(embedded, [["backend engineer", "talent community", "solutions engineer", "never embedded"]]);
    assert.deepEqual([...linked], [["backend engineer", ["software developer", "web developer"]]]);
    assert.deepEqual(uncertain, ["talent community", "solutions engineer", "never embedded"]);
    assert.deepEqual(saved, [
      { title: "backend engineer", standard_title_id: "software developer", rank: 1 },
      { title: "backend engineer", standard_title_id: "web developer", rank: 2 },
    ]);
    assert.deepEqual(recorded, [0]);
    assert.deepEqual(errors, []);
  });

  it("doesn't record anything when nothing is linked", async () => {
    const { fake, saved, recorded } = deps({ "talent community": [n("recruiter", 0.62)] });
    await linkBySimilarity(["talent community"], [], fake, THRESHOLDS);
    assert.deepEqual(recorded, []);
    assert.deepEqual(saved, []);
  });

  it("saves no links when they can't be recorded, and sends the titles to Gemini", async () => {
    const { fake, saved } = deps({ nurse: [n("nurse", 0.97)] });
    fake.recordLinked = async () => {
      throw new Error("db down");
    };
    const errors: string[] = [];
    const { linked, uncertain } = await linkBySimilarity(["nurse"], errors, fake, THRESHOLDS);
    assert.deepEqual([...linked], []);
    assert.deepEqual(uncertain, ["nurse"]);
    assert.deepEqual(saved, []);
    assert.deepEqual(errors, ["recording similarity links failed: db down"]);
  });

  it("reports saving failures, and only warns about embedding ones, without losing the links", async () => {
    const { fake } = deps({ nurse: [n("nurse", 0.97)] });
    fake.embedTitles = async () => ({ embedded: 0, errors: ["quota"], quotaReached: true });
    fake.save = async () => "db down";
    const errors: string[] = [];
    const { linked } = await linkBySimilarity(["nurse"], errors, fake, THRESHOLDS);
    assert.deepEqual([...linked.keys()], ["nurse"]);
    assert.deepEqual(errors, ["saving similarity links failed: db down"]);
  });
});
