import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fitPairOrder, minimise, smoothPairLoss, trainingPairs, type Prepared, type TrainingPerson } from "../pairFit.js";

// A fixed-seed generator, so each test sees the same jobs.
function random(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

describe("trainingPairs", () => {
  it("pairs each GOOD job with each BAD and OKAY one, each kind weighing 1 in all, a pair as its jobs' weights", () => {
    const person: TrainingPerson = {
      features: [[0], [0], [0], [0]],
      labelled: [
        { job: 0, label: "GOOD", weight: 1 },
        { job: 1, label: "GOOD", weight: 3 },
        { job: 2, label: "BAD", weight: 1 },
        { job: 3, label: "OKAY", weight: 2 },
      ],
    };
    assert.deepEqual(trainingPairs(person), [
      { good: 0, other: 2, weight: 0.25 },
      { good: 1, other: 2, weight: 0.75 },
      { good: 0, other: 3, weight: 0.25 },
      { good: 1, other: 3, weight: 0.75 },
    ]);
  });

  it("gives no pairs without a GOOD job, or without any other", () => {
    const only = (label: "GOOD" | "BAD"): TrainingPerson => ({
      features: [[0], [0]],
      labelled: [0, 1].map((job) => ({ job, label, weight: 1 })),
    });
    assert.deepEqual(trainingPairs(only("GOOD")), []);
    assert.deepEqual(trainingPairs(only("BAD")), []);
  });
});

describe("smoothPairLoss", () => {
  // Two people of 30 jobs on 3 features, pairs among their first jobs.
  const next = random(3);
  const people: Prepared[] = [0, 1].map(() => ({
    z: Array.from({ length: 30 }, () => Float64Array.from([next() * 2 - 1, next() * 2 - 1, next() * 2 - 1])),
    pairs: [
      { good: 0, other: 1, weight: 0.5 },
      { good: 2, other: 3, weight: 0.5 },
      { good: 4, other: 5, weight: 1 },
    ],
  }));
  const options = { lambda: 0.1, tau: 0.3, top: 10 };
  const w0 = [0.2, -0.1, 0.3];

  it("has the gradient of its value", () => {
    const w = [0.5, -0.4, 0.8];
    const { gradient } = smoothPairLoss(w, people, w0, options);
    for (let j = 0; j < w.length; j++) {
      const step = 1e-6;
      const up = smoothPairLoss(
        w.map((v, k) => (k === j ? v + step : v)),
        people,
        w0,
        options,
      ).value;
      const down = smoothPairLoss(
        w.map((v, k) => (k === j ? v - step : v)),
        people,
        w0,
        options,
      ).value;
      assert.ok(Math.abs((up - down) / (2 * step) - gradient[j]!) < 1e-5, `component ${j}`);
    }
  });

  it("is near 0 when every GOOD job is far above its pair and the list's cut-off, and near 2 when far below", () => {
    // One feature: GOOD jobs at +1, the rest at -1, so w scales how far apart they are.
    const far: Prepared[] = [
      {
        z: [Float64Array.from([1]), Float64Array.from([-1]), ...Array.from({ length: 5 }, () => Float64Array.from([-1]))],
        pairs: [{ good: 0, other: 1, weight: 1 }],
      },
    ];
    const at = (w: number) => smoothPairLoss([w], far, [w], { lambda: 0, tau: 0.1, top: 2 }).value;
    assert.ok(at(5) < 1e-6);
    assert.ok(Math.abs(at(-5) - 2) < 1e-6, "wrong and off the list: counted twice");
  });

  it("counts no list cut-off when every job fits in the list", () => {
    const small: Prepared[] = [{ z: [Float64Array.from([-1]), Float64Array.from([1])], pairs: [{ good: 0, other: 1, weight: 1 }] }];
    const { value } = smoothPairLoss([5], small, [5], { lambda: 0, tau: 0.1, top: 10 });
    assert.ok(Math.abs(value - 1) < 1e-6, "wrong once, never off the list");
  });
});

describe("minimise", () => {
  it("finds the minimum of a quadratic and of Rosenbrock's valley", () => {
    const quadratic = (x: number[]) => ({
      value: (x[0]! - 3) ** 2 + 10 * (x[1]! + 1) ** 2,
      gradient: [2 * (x[0]! - 3), 20 * (x[1]! + 1)],
    });
    const q = minimise(quadratic, [0, 0]);
    assert.ok(Math.abs(q.x[0]! - 3) < 1e-4 && Math.abs(q.x[1]! + 1) < 1e-4, q.x.join());
    const rosenbrock = (x: number[]) => ({
      value: (1 - x[0]!) ** 2 + 100 * (x[1]! - x[0]! ** 2) ** 2,
      gradient: [-2 * (1 - x[0]!) - 400 * x[0]! * (x[1]! - x[0]! ** 2), 200 * (x[1]! - x[0]! ** 2)],
    });
    const r = minimise(rosenbrock, [-1.2, 1], { maxSteps: 500, valueTolerance: 0 });
    assert.ok(Math.abs(r.x[0]! - 1) < 1e-3 && Math.abs(r.x[1]! - 1) < 1e-3, r.x.join());
  });

  it("stops at once at a minimum", () => {
    const flat = minimise((x) => ({ value: x[0]! ** 2, gradient: [2 * x[0]!] }), [0]);
    assert.equal(flat.steps, 0);
  });
});

describe("fitPairOrder", () => {
  // People whose GOOD jobs score high on the first feature and BAD ones low; the second feature is noise. 400 jobs
  // each, 60 labelled.
  function people(seed: number): TrainingPerson[] {
    const next = random(seed);
    return [0, 1, 2].map(() => {
      const features = Array.from({ length: 400 }, () => [next(), next()]);
      const labelled = features.slice(0, 60).map((row, job) => {
        const quality = row[0]! + 0.15 * (next() - 0.5);
        return { job, label: quality > 0.7 ? ("GOOD" as const) : quality > 0.5 ? ("OKAY" as const) : ("BAD" as const), weight: 1 };
      });
      return { features, labelled };
    });
  }

  it("weighs the feature that orders the labels, not the noise, and orders the labelled jobs nearly all right", () => {
    const training = people(11);
    const fit = fitPairOrder(training, { lambda: 0.01, tau: 0.25, top: 50 });
    assert.ok(fit.coefficients[0]! > 5 * Math.abs(fit.coefficients[1]!), fit.coefficients.join());
    let right = 0;
    let n = 0;
    for (const person of training) {
      const score = (job: number) => fit.intercept + person.features[job]!.reduce((sum, v, j) => sum + v * fit.coefficients[j]!, 0);
      for (const good of person.labelled.filter((item) => item.label === "GOOD"))
        for (const bad of person.labelled.filter((item) => item.label === "BAD")) {
          n++;
          if (score(good.job) > score(bad.job)) right++;
        }
    }
    assert.ok(right / n > 0.95, `${right}/${n}`);
  });

  it("scales the weights so p is a chance: GOOD jobs mostly at 0.5 or more, BAD ones mostly below", () => {
    const training = people(12);
    const fit = fitPairOrder(training, { lambda: 0.01, tau: 0.25, top: 50 });
    const p = (person: TrainingPerson, job: number) =>
      1 / (1 + Math.exp(-(fit.intercept + person.features[job]!.reduce((sum, v, j) => sum + v * fit.coefficients[j]!, 0))));
    const share = (label: string, test: (value: number) => boolean) => {
      const items = training.flatMap((person) => person.labelled.filter((item) => item.label === label).map((item) => p(person, item.job)));
      return items.filter(test).length / items.length;
    };
    assert.ok(share("GOOD", (v) => v >= 0.5) > 0.8);
    assert.ok(share("BAD", (v) => v < 0.5) > 0.9);
  });

  it("gives the same fit every time", () => {
    const options = { lambda: 0.03, tau: 0.25, top: 50 };
    assert.deepEqual(fitPairOrder(people(13), options), fitPairOrder(people(13), options));
  });

  it("refuses to fit without labelled jobs", () => {
    assert.throws(() => fitPairOrder([{ features: [[1, 2]], labelled: [] }], { lambda: 0.01, tau: 0.25, top: 50 }), /no labelled jobs/);
  });
});
