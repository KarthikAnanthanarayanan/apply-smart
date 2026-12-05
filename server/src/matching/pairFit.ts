import { fitLogistic, type Example, type LogisticFit } from "./logistic.js";

// Fits the match model (matchFormula.ts) to the order labelled jobs should come in, for scripts/calibrate.ts --retrain.
// Calibration judges a list by its order (scripts/calibrate.ts: pairs): each GOOD job should rank above each OKAY
// and BAD job of the same person, and a GOOD job off the list is worse still. So the weights are those that minimise a
// smooth version of that loss over the training labels, Yours's cut-off included, started from a plain logistic fit
// of the labels and kept near it. A logistic fit of the labels on the weighted sum then sets its scale and intercept,
// so p is still the chance of a good match, which picks how many jobs make Yours.

export type Label = "GOOD" | "OKAY" | "BAD";

export interface TrainingPerson {
  features: number[][]; // every open job's features for the person, in the model's order
  labelled: { job: number; label: Label; weight: number }[]; // their training jobs: an index into features, its label, how much it counts
}

export interface PairFitOptions {
  lambda: number; // how strongly the weights are held to the logistic fit's (on standardised features)
  tau: number; // how sharp the smooth loss is: a wrong pair counts about fully once the GOOD job is tau below
  top: number; // Yours's length: a GOOD job below this many others counts as off the list
}

const INIT_LAMBDA = 0.1; // the logistic fit the weights start from (logistic.ts's penalty, examples weighing 1 on average)
const CALIBRATION_LAMBDA = 1e-6; // all but unpenalised: the scale and intercept are two numbers fitted on every label
const OKAY_WEIGHT = 0.5; // an OKAY job is half a good match, half not, for the logistic fits

const sigmoid = (x: number) => 1 / (1 + Math.exp(-Math.max(-50, Math.min(50, x))));

export interface Pair {
  good: number;
  other: number;
  weight: number;
}

export interface Prepared {
  z: Float64Array[]; // standardised features of each job
  pairs: Pair[];
}

// Each person's GOOD-BAD and GOOD-OKAY pairs. Both kinds weigh 1 in all for the person, as the loss weighs them, and a
// pair weighs the product of its two jobs' weights within its kind.
export function trainingPairs(person: TrainingPerson): Pair[] {
  const goods = person.labelled.filter((item) => item.label === "GOOD");
  const result: Pair[] = [];
  for (const other of ["BAD", "OKAY"] as const) {
    const others = person.labelled.filter((item) => item.label === other);
    const kind = goods.flatMap((good) => others.map((item) => ({ good: good.job, other: item.job, weight: good.weight * item.weight })));
    const total = kind.reduce((sum, pair) => sum + pair.weight, 0);
    if (total > 0) for (const pair of kind) result.push({ ...pair, weight: pair.weight / total });
  }
  return result;
}

// The value (top + 1)th from the top, and its index: the best score off a list of top. -Infinity when every job fits.
function cutOff(scores: Float64Array, top: number): { value: number; at: number } {
  if (scores.length <= top) return { value: -Infinity, at: -1 };
  const order = Array.from(scores.keys());
  // Quickselect for the element with top elements above it.
  let low = 0;
  let high = order.length - 1;
  const want = top;
  while (low < high) {
    const pivot = scores[order[(low + high) >> 1]!]!;
    let i = low;
    let j = high;
    while (i <= j) {
      while (scores[order[i]!]! > pivot) i++;
      while (scores[order[j]!]! < pivot) j--;
      if (i <= j) {
        [order[i], order[j]] = [order[j]!, order[i]!];
        i++;
        j--;
      }
    }
    if (want <= j) high = j;
    else if (want >= i) low = i;
    else break;
  }
  const at = order[want]!;
  return { value: scores[at]!, at };
}

// The smooth pair loss of standardised weights w, and its gradient: for each pair, how wrong its order is
// (sigmoid((other - good) / tau)), doubled as its GOOD job falls off the list (sigmoid((cut-off - good) / tau)), weighed,
// summed per person and averaged over people with pairs, plus lambda times w's squared distance from w0.
export function smoothPairLoss(
  w: number[],
  people: Prepared[],
  w0: number[],
  { lambda, tau, top }: PairFitOptions,
): { value: number; gradient: number[] } {
  const width = w.length;
  const gradient = new Array<number>(width).fill(0);
  let value = 0;
  let counted = 0;
  for (const person of people) {
    if (person.pairs.length === 0) continue;
    counted++;
    const scores = new Float64Array(person.z.length);
    person.z.forEach((row, i) => {
      let s = 0;
      for (let j = 0; j < width; j++) s += row[j]! * w[j]!;
      scores[i] = s;
    });
    const cut = cutOff(scores, top);
    for (const { good, other, weight } of person.pairs) {
      const sg = scores[good]!;
      const wrong = sigmoid((scores[other]! - sg) / tau);
      const off = cut.at === -1 ? 0 : sigmoid((cut.value - sg) / tau);
      value += weight * wrong * (1 + off);
      const dWrong = (weight * (1 + off) * wrong * (1 - wrong)) / tau;
      const dOff = (weight * wrong * off * (1 - off)) / tau;
      const zg = person.z[good]!;
      const zo = person.z[other]!;
      const zc = cut.at === -1 ? zg : person.z[cut.at]!;
      for (let j = 0; j < width; j++) gradient[j]! += dWrong * (zo[j]! - zg[j]!) + dOff * (zc[j]! - zg[j]!);
    }
  }
  const n = Math.max(counted, 1);
  value /= n;
  for (let j = 0; j < width; j++) {
    gradient[j] = gradient[j]! / n + 2 * lambda * (w[j]! - w0[j]!);
    value += lambda * (w[j]! - w0[j]!) ** 2;
  }
  return { value, gradient };
}

export interface MinimiseOptions {
  maxSteps?: number;
  gradientTolerance?: number; // stop when every gradient component is below this
  valueTolerance?: number; // or when a step improves the value by less than this share of it
}

const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i]!, 0);

// Minimises f from x0 by L-BFGS (the last 10 steps' curvature) with a line search that keeps each step's decrease and
// curvature conditions (weak Wolfe).
export function minimise(
  f: (x: number[]) => { value: number; gradient: number[] },
  x0: number[],
  { maxSteps = 300, gradientTolerance = 1e-5, valueTolerance = 2.2e-9 }: MinimiseOptions = {},
): { x: number[]; value: number; steps: number } {
  const MEMORY = 10;
  let x = [...x0];
  let { value, gradient } = f(x);
  const history: { s: number[]; y: number[]; rho: number }[] = [];
  let steps = 0;
  for (; steps < maxSteps; steps++) {
    if (Math.max(...gradient.map(Math.abs)) < gradientTolerance) break;
    // Two-loop recursion: direction = -H gradient.
    const q = [...gradient];
    const alphas: number[] = [];
    for (let k = history.length - 1; k >= 0; k--) {
      const { s, y, rho } = history[k]!;
      const alpha = rho * dot(s, q);
      alphas[k] = alpha;
      for (let i = 0; i < q.length; i++) q[i]! -= alpha * y[i]!;
    }
    const last = history.at(-1);
    const gamma = last ? dot(last.s, last.y) / dot(last.y, last.y) : 1 / Math.max(1, Math.sqrt(dot(gradient, gradient)));
    for (let i = 0; i < q.length; i++) q[i]! *= gamma;
    for (let k = 0; k < history.length; k++) {
      const { s, y, rho } = history[k]!;
      const beta = rho * dot(y, q);
      for (let i = 0; i < q.length; i++) q[i]! += s[i]! * (alphas[k]! - beta);
    }
    let direction = q.map((v) => -v);
    let slope = dot(gradient, direction);
    if (!(slope < 0)) {
      // Not a descent direction: start again from steepest descent.
      history.length = 0;
      direction = gradient.map((v) => -v);
      slope = dot(gradient, direction);
    }
    // Weak Wolfe line search by bracketing and bisection.
    let low = 0;
    let high = Infinity;
    let step = 1;
    let next = { x, value, gradient };
    let found = false;
    for (let tries = 0; tries < 50; tries++) {
      const candidate = x.map((v, i) => v + step * direction[i]!);
      const result = f(candidate);
      if (result.value > value + 1e-4 * step * slope || !Number.isFinite(result.value)) high = step;
      else if (dot(result.gradient, direction) < 0.9 * slope) {
        low = step;
        next = { x: candidate, ...result };
        found = true;
      } else {
        next = { x: candidate, ...result };
        found = true;
        break;
      }
      step = high === Infinity ? 2 * low : (low + high) / 2;
    }
    if (!found) break;
    const s = next.x.map((v, i) => v - x[i]!);
    const y = next.gradient.map((v, i) => v - gradient[i]!);
    const sy = dot(s, y);
    if (sy > 1e-12) {
      history.push({ s, y, rho: 1 / sy });
      if (history.length > MEMORY) history.shift();
    }
    const improvement = value - next.value;
    x = next.x;
    value = next.value;
    gradient = next.gradient;
    if (improvement <= valueTolerance * Math.max(Math.abs(value), Math.abs(value + improvement), 1)) {
      steps++;
      break;
    }
  }
  return { x, value, steps };
}

// The labelled jobs as logistic examples on these features (OKAY half a 1, half a 0), each weighing its weight.
function examples(people: TrainingPerson[], featuresOf: (person: TrainingPerson, job: number) => number[]): Example[] {
  return people.flatMap((person) =>
    person.labelled.flatMap(({ job, label, weight }): Example[] => {
      const x = featuresOf(person, job);
      if (label === "OKAY")
        return [
          { x, y: 1, weight: OKAY_WEIGHT * weight },
          { x, y: 0, weight: (1 - OKAY_WEIGHT) * weight },
        ];
      return [{ x, y: label === "GOOD" ? 1 : 0, weight }];
    }),
  );
}

// The model's intercept and weights on the raw features (see the top of the file).
export function fitPairOrder(people: TrainingPerson[], options: PairFitOptions): LogisticFit {
  const all = people.flatMap((person) => person.features);
  if (all.length === 0 || people.every((person) => person.labelled.length === 0)) throw new Error("no labelled jobs to fit");
  const width = all[0]!.length;
  const mean = Array.from({ length: width }, (_, j) => all.reduce((sum, row) => sum + row[j]!, 0) / all.length);
  const sd = mean.map((mu, j) => Math.sqrt(all.reduce((sum, row) => sum + (row[j]! - mu) ** 2, 0) / all.length) || 1);
  const prepared: Prepared[] = people.map((person) => ({
    z: person.features.map((row) => Float64Array.from(row, (v, j) => (v - mean[j]!) / sd[j]!)),
    pairs: trainingPairs(person),
  }));

  const pointwise = examples(people, (person, job) => person.features[job]!);
  const meanWeight = pointwise.reduce((sum, e) => sum + e.weight, 0) / pointwise.length;
  const init = fitLogistic(
    pointwise.map((e) => ({ ...e, weight: e.weight / meanWeight })),
    INIT_LAMBDA,
  );
  const w0 = init.coefficients.map((c, j) => c * sd[j]!);
  const { x } = minimise((w) => smoothPairLoss(w, prepared, w0, options), w0);
  const direction = x.map((v, j) => v / sd[j]!);

  const calibration = fitLogistic(
    examples(people, (person, job) => [dot(person.features[job]!, direction)]),
    CALIBRATION_LAMBDA,
  );
  const scale = calibration.coefficients[0]!;
  return { intercept: calibration.intercept, coefficients: direction.map((c) => c * scale) };
}
