import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fitLogistic, type Example } from "../logistic.js";

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

// Examples whose labels are exactly as likely as a known model says: at each point, a 1 weighted by the model's p and
// a 0 weighted by the rest. Fitted without a penalty, they give back the model.
function fromModel(intercept: number, coefficients: number[], points: number[][]): Example[] {
  return points.flatMap((x) => {
    const p = sigmoid(intercept + x.reduce((sum, v, j) => sum + v * coefficients[j]!, 0));
    return [
      { x, y: 1 as const, weight: p },
      { x, y: 0 as const, weight: 1 - p },
    ];
  });
}

const grid: number[][] = [];
for (let a = -2; a <= 2; a += 0.5) for (let b = 0; b <= 1; b += 0.25) grid.push([a, b, a * b > 0.2 ? 1 : 0]);

const close = (actual: number, expected: number, within: number, what: string) =>
  assert.ok(Math.abs(actual - expected) < within, `${what}: ${actual} ≈ ${expected}`);

describe("fitLogistic", () => {
  it("gives back the model the examples were made from, on the features' own scale", () => {
    const fit = fitLogistic(fromModel(-1.5, [0.8, 3, -2], grid), 1e-9);
    close(fit.intercept, -1.5, 1e-5, "intercept");
    [0.8, 3, -2].forEach((c, j) => close(fit.coefficients[j]!, c, 1e-5, `coefficient ${j}`));
  });

  it("shrinks the coefficients the more lambda is, but never the intercept", () => {
    const examples = fromModel(-1.5, [0.8, 3, -2], grid);
    const size = (lambda: number) => Math.hypot(...fitLogistic(examples, lambda).coefficients);
    assert.ok(size(1) < size(0.01) && size(100) < size(1));
    // With every coefficient held at 0, the intercept is the log odds of the examples' weighted share of 1s.
    const share = examples.reduce((sum, e) => sum + e.weight * e.y, 0) / examples.reduce((sum, e) => sum + e.weight, 0);
    const flat = fitLogistic(examples, 1e9);
    assert.ok(flat.coefficients.every((c) => Math.abs(c) < 1e-6));
    close(flat.intercept, Math.log(share / (1 - share)), 1e-6, "intercept");
  });

  it("counts an example of weight 2 as the example twice", () => {
    const once: Example[] = [
      { x: [0.1], y: 0, weight: 1 },
      { x: [0.4], y: 1, weight: 1 },
      { x: [0.6], y: 0, weight: 1 },
      { x: [0.9], y: 1, weight: 1 },
    ];
    // Without a penalty: standardising counts examples, not weights, so a penalty would weigh the two a little apart.
    const twice = fitLogistic([...once, once[1]!], 1e-9);
    const weighted = fitLogistic(
      once.map((e, i) => (i === 1 ? { ...e, weight: 2 } : e)),
      1e-9,
    );
    close(weighted.intercept, twice.intercept, 1e-6, "intercept");
    close(weighted.coefficients[0]!, twice.coefficients[0]!, 1e-6, "coefficient");
  });

  it("gives a feature that never varies no weight", () => {
    const examples = fromModel(
      0.5,
      [2, 0],
      grid.map(([a]) => [a!, 7]),
    );
    const fit = fitLogistic(examples, 1e-9);
    assert.equal(fit.coefficients[1], 0);
    close(fit.coefficients[0]!, 2, 1e-5, "the other coefficient");
  });

  it("fits separable examples without running away, the penalty holding the weights", () => {
    const examples: Example[] = [0, 0.1, 0.2, 0.8, 0.9, 1].map((v) => ({ x: [v], y: v > 0.5 ? 1 : 0, weight: 1 }));
    const fit = fitLogistic(examples, 0.1);
    assert.ok(Number.isFinite(fit.coefficients[0]!) && fit.coefficients[0]! > 0);
    assert.ok(sigmoid(fit.intercept + fit.coefficients[0]!) > 0.9 && sigmoid(fit.intercept) < 0.1);
  });

  it("refuses to fit no examples", () => {
    assert.throws(() => fitLogistic([], 1), /no examples/);
  });
});
