import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MatchModelRow } from "../../../../database/queries/matchModels.js";
import { FEATURES, MATCH_FORMULA, MODEL } from "../matchFormula.js";
import { CODE_MODEL, modelFrom, modelInUse } from "../modelInUse.js";

const saved = (over: Partial<MatchModelRow> = {}): MatchModelRow => ({
  version: MODEL.version + 1,
  trained_at: "2026-12-07T15:00:00.000Z",
  starting_point: -20,
  weights: Object.fromEntries(FEATURES.map((feature, i) => [feature, i / 10])),
  ...over,
});

describe("modelFrom", () => {
  it("uses matchFormula.ts's model, the very same object, while no newer one is saved", () => {
    assert.equal(modelFrom(null), CODE_MODEL);
    assert.equal(modelFrom(null).formula, MATCH_FORMULA);
    assert.equal(modelFrom(saved({ version: MODEL.version })), CODE_MODEL);
    assert.equal(modelFrom(saved({ version: MODEL.version - 1 })), CODE_MODEL);
  });

  it("uses a newer saved model's starting point and weights, keeping the rest of the formula", () => {
    const model = modelFrom(saved());
    assert.equal(model.version, MODEL.version + 1);
    assert.equal(model.trainedAt.toISOString(), "2026-12-07T15:00:00.000Z");
    assert.equal(model.formula.startingPoint, -20);
    assert.equal(model.formula.weights[FEATURES[1]!], 0.1);
    assert.deepEqual({ ...model.formula, startingPoint: 0, weights: {} }, { ...MATCH_FORMULA, startingPoint: 0, weights: {} });
  });

  it("falls back to matchFormula.ts's model when a saved one lacks a signal, has one too many, or isn't a number", () => {
    const { [FEATURES[0]!]: _dropped, ...lacking } = saved().weights;
    assert.equal(modelFrom(saved({ weights: lacking })), CODE_MODEL);
    assert.equal(modelFrom(saved({ weights: { ...saved().weights, removedSignal: 1 } })), CODE_MODEL);
    assert.equal(modelFrom(saved({ weights: { ...saved().weights, [FEATURES[2]!]: Number.NaN } })), CODE_MODEL);
    assert.equal(modelFrom(saved({ starting_point: Number.NaN })), CODE_MODEL);
  });
});

describe("modelInUse", () => {
  it("falls back to matchFormula.ts's model when the saved one can't be read", async () => {
    assert.equal(
      await modelInUse(async () => {
        throw new Error("database is down");
      }),
      CODE_MODEL,
    );
  });
});
