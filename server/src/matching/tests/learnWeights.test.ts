import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  fitChanceOfGood,
  keepOnlyIfBetter,
  keepSigns,
  learnWeights,
  limitEachMove,
  mistakeScore,
  nudgeWeightsTowardsWhatUsersDid,
  pairsToOrder,
  placesInList,
  SMALLEST_LIMITED_WEIGHT,
  type Person,
} from "../learnWeights.js";
import { FEATURES, MATCH_FORMULA, MODEL, type Feature } from "../matchFormula.js";
import { modelBlock, saveModel } from "../retrainFromUsers.js";

const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;

describe("judging a list", () => {
  it("counts the share of GOOD jobs below a BAD or OKAY one, ties as half, a GOOD off the list double", () => {
    const places = placesInList([
      { id: "g1", score: 90 },
      { id: "b1", score: 80 },
      { id: "g2", score: 70 },
      { id: "o1", score: 70 },
    ]);
    // g1 > b1 right, g2 < b1 wrong: 1/2. g1 > o1 right, g2 ties o1: 0.5/2.
    const labelled = [
      { id: "g1", label: "GOOD" as const },
      { id: "g2", label: "GOOD" as const },
      { id: "b1", label: "BAD" as const },
      { id: "o1", label: "OKAY" as const },
    ];
    assert.equal(mistakeScore(labelled, places), 0.5 + 0.25);
    assert.equal(mistakeScore([...labelled, { id: "gone", label: "GOOD" }], places), (1 + 2) / 3 + (0.5 + 2) / 3);
  });

  it("weighs each kind of pair 1 in all for a person", () => {
    const person: Person = {
      signals: [[0], [0], [0]],
      labelled: [
        { job: 0, label: "GOOD", weight: 2 },
        { job: 1, label: "BAD", weight: 1 },
        { job: 2, label: "BAD", weight: 3 },
      ],
    };
    assert.deepEqual(
      pairsToOrder(person).map((pair) => pair.weight),
      [0.25, 0.75],
    );
  });
});

describe("keeping learning safe", () => {
  it("keeps every number within 20% of the weights in use, and a sign-limited weight on its side", () => {
    const now = { startingPoint: -10, weights: { ...zero, roleMatch: 10, stagePreferred: 0.05, studentPlainRole: -1 } };
    const next = {
      startingPoint: -20,
      weights: { ...zero, roleMatch: 5, stagePreferred: -3, studentPlainRole: 2, resumeFitVsYourAverage: 4 },
    };
    const limited = limitEachMove(next, now);
    assert.equal(limited.startingPoint, -12);
    assert.equal(limited.weights.roleMatch, 8);
    assert.equal(limited.weights.stagePreferred, 0.04);
    assert.equal(limited.weights.studentPlainRole, -0.8);
    assert.equal(limited.weights.resumeFitVsYourAverage, 0); // a weight of 0 in use can't move
  });

  it("puts a sign-limited weight on its side of 0", () => {
    const kept = keepSigns({ weights: { ...zero, stagePreferred: -2, studentPlainRole: 3 } });
    assert.equal(kept.weights.stagePreferred, SMALLEST_LIMITED_WEIGHT);
    assert.equal(kept.weights.studentPlainRole, -SMALLEST_LIMITED_WEIGHT);
  });

  it("keeps new weights only when no check is worse, and never on a check with nothing to compare", () => {
    assert.equal(keepOnlyIfBetter([{ name: "newest", next: 0.2, now: 0.2 }]).keep, true);
    assert.equal(keepOnlyIfBetter([{ name: "newest", next: 0.21, now: 0.2 }]).keep, false);
    assert.equal(keepOnlyIfBetter([{ name: "newest", next: NaN, now: 0.2 }]).keep, false);
  });
});

describe("learning", () => {
  it("nudges towards the lowest point of a simple bowl", () => {
    const bowl = (w: number[]) => ({ value: (w[0]! - 3) ** 2 + 2 * (w[1]! + 1) ** 2, slope: [2 * (w[0]! - 3), 4 * (w[1]! + 1)] });
    const { weights } = nudgeWeightsTowardsWhatUsersDid(bowl, [0, 0]);
    assert.ok(Math.abs(weights[0]! - 3) < 1e-4 && Math.abs(weights[1]! + 1) < 1e-4);
  });

  it("fits a chance that rises with a signal that predicts GOOD", () => {
    const examples = Array.from({ length: 40 }, (_, i) => ({
      signals: [i / 40],
      good: (i >= 15 && i % 7 !== 0 ? 1 : 0) as 0 | 1,
      weight: 1,
    }));
    assert.ok(fitChanceOfGood(examples, 0.1).weights[0]! > 0);
  });

  it("learns to rank the GOOD jobs first, keeping stagePreferred positive and studentPlainRole negative", () => {
    // Twenty jobs a person: the GOOD ones have a high role match; stagePreferred is set on BAD jobs only, so left alone
    // its weight would go negative.
    const people: Person[] = Array.from({ length: 6 }, (_, p) => {
      const signals = Array.from({ length: 20 }, (_, i) => {
        const row = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
        row.roleMatch = 0.5 + ((i * 7 + p) % 20) / 40;
        row.stagePreferred = i % 5 === 0 ? 1 : 0;
        row.studentPlainRole = i % 3 === 0 ? 1 : 0;
        return FEATURES.map((feature) => row[feature]);
      });
      const roleMatch = FEATURES.indexOf("roleMatch");
      const labelled = signals.map((row, job) => ({
        job,
        label: row[roleMatch]! > 0.8 && row[FEATURES.indexOf("stagePreferred")] === 0 ? ("GOOD" as const) : ("BAD" as const),
        weight: 1,
      }));
      return { signals, labelled };
    });
    const learned = learnWeights(people, { weightRestraint: 0.03, sharpness: 0.25, yoursSize: 5 });
    assert.ok(learned.weights.roleMatch > 0);
    assert.ok(learned.weights.stagePreferred >= SMALLEST_LIMITED_WEIGHT);
    assert.ok(learned.weights.studentPlainRole <= -SMALLEST_LIMITED_WEIGHT);
  });
});

describe("saving the weights", () => {
  it("rewrites only the MODEL block of matchFormula.ts", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "model-")), "matchFormula.ts");
    writeFileSync(file, "before\n// MODEL START\nold\n// MODEL END\nafter\n");
    const model = {
      version: 7,
      trained: "2026-12-31",
      startingPoint: -1.23456,
      weights: { ...MATCH_FORMULA.weights },
      learnedWith: MODEL.learnedWith,
    };
    saveModel(model, "a test.", file);
    const saved = readFileSync(file, "utf8");
    assert.ok(saved.startsWith("before\n// MODEL START\n// Version 7, trained 2026-12-31: a test.\n"));
    assert.ok(saved.endsWith("// MODEL END\nafter\n"));
    assert.ok(saved.includes("startingPoint: -1.2346,"));
    assert.equal(saved, `before\n${modelBlock(model, "a test.")}\nafter\n`);
  });

  it("matches the block matchFormula.ts holds now, so a retrain rewrites it in the same shape", () => {
    const source = readFileSync(path.resolve(import.meta.dirname, "../matchFormula.ts"), "utf8");
    assert.ok(source.includes("// MODEL START") && source.includes("// MODEL END"));
  });
});
