// L2-regularised logistic regression, fitted by Newton's method, for retraining the match model
// (scripts/calibrate.ts --retrain). Each feature is standardised over the examples before fitting, so the penalty weighs
// every feature alike whatever its scale, and the intercept isn't penalised. The weights returned are on the raw
// features, as the model uses them.

export interface Example {
  x: number[];
  y: 0 | 1;
  weight: number; // how much the example counts: 2 is the same as the example twice
}

export interface LogisticFit {
  intercept: number;
  coefficients: number[];
}

const MAX_STEPS = 100;
const TOLERANCE = 1e-10;

// Solves a x = b by Gaussian elimination with partial pivoting.
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    if (Math.abs(m[pivot]![col]!) < 1e-300) throw new Error("the system is singular: give lambda above 0");
    [m[col], m[pivot]] = [m[pivot]!, m[col]!];
    for (let row = col + 1; row < n; row++) {
      const factor = m[row]![col]! / m[col]![col]!;
      for (let k = col; k <= n; k++) m[row]![k]! -= factor * m[col]![k]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = m[row]![n]!;
    for (let k = row + 1; k < n; k++) sum -= m[row]![k]! * x[k]!;
    x[row] = sum / m[row]![row]!;
  }
  return x;
}

// Minimises the weighted log loss plus lambda/2 times the squared coefficients of the standardised features.
export function fitLogistic(examples: Example[], lambda: number): LogisticFit {
  if (examples.length === 0) throw new Error("no examples to fit");
  const width = examples[0]!.x.length;
  const mean = Array.from({ length: width }, (_, j) => examples.reduce((sum, e) => sum + e.x[j]!, 0) / examples.length);
  const sd = mean.map((mu, j) => Math.sqrt(examples.reduce((sum, e) => sum + (e.x[j]! - mu) ** 2, 0) / examples.length) || 1);
  const z = examples.map((e) => [1, ...e.x.map((v, j) => (v - mean[j]!) / sd[j]!)]);
  const size = width + 1;
  const penalty = Array.from({ length: size }, (_, j) => (j === 0 ? 0 : lambda));
  const beta = new Array<number>(size).fill(0);
  for (let step = 0; step < MAX_STEPS; step++) {
    const gradient = beta.map((b, j) => penalty[j]! * b);
    const hessian = Array.from({ length: size }, (_, j) => Array.from({ length: size }, (_, k) => (j === k ? penalty[j]! : 0)));
    examples.forEach((e, i) => {
      const row = z[i]!;
      const p = 1 / (1 + Math.exp(-row.reduce((sum, v, j) => sum + v * beta[j]!, 0)));
      const residual = e.weight * (p - e.y);
      const curvature = e.weight * p * (1 - p);
      for (let j = 0; j < size; j++) {
        gradient[j]! += residual * row[j]!;
        for (let k = 0; k <= j; k++) hessian[j]![k]! += curvature * row[j]! * row[k]!;
      }
    });
    for (let j = 0; j < size; j++) for (let k = j + 1; k < size; k++) hessian[j]![k] = hessian[k]![j]!;
    const change = solve(hessian, gradient);
    change.forEach((c, j) => (beta[j]! -= c));
    if (Math.max(...change.map(Math.abs)) < TOLERANCE) break;
  }
  const coefficients = beta.slice(1).map((b, j) => b / sd[j]!);
  return { intercept: beta[0]! - coefficients.reduce((sum, c, j) => sum + c * mean[j]!, 0), coefficients };
}
