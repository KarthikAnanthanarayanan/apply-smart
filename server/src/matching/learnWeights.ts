import { FEATURES, matchScore, chanceOfGoodMatch, type Feature, type MatchFormula } from "./matchFormula.js";

// How the match model learns its weights from labelled jobs, and how a set of weights is judged.
//
// In: people, each with every open job's signals (featuresOf in shortlist.ts) and some of those jobs labelled GOOD,
// OKAY or BAD (from real users' behaviour: userFeedback.ts).
// Out: a starting point and one weight per signal (matchFormula.ts's MODEL), and the "mistake score" of any set of
// weights: the share of GOOD jobs a list ranks below a job that isn't GOOD.
// Where it fits: signals -> score -> Yours -> learning from users. retrainFromUsers.ts calls learnWeights, then
// mistakeScore to decide whether to keep the result.
//
// Learning, in steps:
//   1. Predict: with the current weights, add up each job's evidence (each signal times its weight, plus the starting
//      point) for every job a person was shown.
//   2. Compare with what users did: for every pair of a GOOD job and a job that isn't, count a mistake when the
//      GOOD job's evidence is lower. A GOOD job that falls out of Yours altogether counts double.
//   3. Nudge each weight a little in the direction that makes fewer mistakes.
//   4. Repeat until nudging no longer helps.
//   5. Check the new weights on recent behaviour they never learned from (retrainFromUsers.ts), and keep them only if
//      they make no more mistakes there than the weights in use now.
//
// A tiny worked example. One person, two jobs, one signal (titleWordOverlap) with weight 1 and a starting point of 0:
//   job A (they applied: GOOD) has titleWordOverlap 0.5, so evidence 1 x 0.5 = 0.5
//   job B (they took it back: BAD) has titleWordOverlap 1.0, so evidence 1 x 1.0 = 1.0
// B ranks above A: one mistake. The nudge lowers the weight (say to 0.8: A 0.4, B 0.8, still a mistake but a smaller
// one, as the mistake is smoothed: how far B is ahead matters), and steps repeat until other signals that tell A and B
// apart carry them into the right order, or the weight-restraint (below) stops the weight moving further.

export type Label = "GOOD" | "OKAY" | "BAD";

export interface Person {
  signals: number[][]; // every open job's signals, in FEATURES order
  labelled: { job: number; label: Label; weight: number }[]; // their labelled jobs: a place in signals, a label, how much it counts
}

export interface LearningSettings {
  // How strongly each weight is held near the first guess (step 0 below). Bigger keeps the weights closer to it; 0
  // lets them go anywhere. Picked by trying a few and keeping the one that does best on jobs it didn't learn from.
  weightRestraint: number;
  // How sharply a mistake is counted: a pair in the wrong order counts as a whole mistake once the GOOD job's evidence
  // is about this much below the other's, and as a fraction of one when they're nearly level. Smaller is sharper.
  sharpness: number;
  // How many jobs Yours holds: a GOOD job below that many others has fallen off the list.
  yoursSize: number;
}

// Signals whose weight must keep its sign however learning goes, because common sense says which way they point: a
// closer title or the same field never counts against a job, nor a job near the user; an in-field internship never
// counts against an early student, nor a plain job for them; a job two or more levels up, or an internship after
// study, never counts for one.
export const SIGN_LIMITS: Partial<Record<Feature, "positive" | "negative">> = {
  roleMatch: "positive",
  fieldMatch: "positive",
  stagePreferred: "positive",
  studentPlainRole: "negative",
  levelTwoAbove: "negative",
  levelThreeAbove: "negative",
  internshipAfterStudy: "negative",
  nearYou: "positive",
  inYourState: "positive",
  levelTwoBelow: "negative",
};
// The least a sign-limited weight is allowed to be, in the right direction: "positive" means at least this.
export const SMALLEST_LIMITED_WEIGHT = 0.01;
// How hard learning is pushed back when a sign-limited weight drifts the wrong way.
const SIGN_PUSH_BACK = 1000;

const OKAY_COUNTS_AS_GOOD = 0.5; // for the first guess, an OKAY job is half a good match and half not
const FIRST_GUESS_RESTRAINT = 0.1;
const CHANCE_FIT_RESTRAINT = 1e-6; // all but none: two numbers fitted on every label

// The chance a value is a "yes", from its evidence: squashes any total into a number between 0 and 1 (0 evidence is
// 0.5, strong positive evidence is near 1, strong negative evidence near 0). Kept between -50 and 50, past which the
// answer is 0 or 1 anyway.
export function squashToChance(evidence: number): number {
  const kept = Math.max(-50, Math.min(50, evidence));
  return 1 / (1 + Math.exp(-kept));
}

// ---- Judging a set of weights

// The person's Yours list as these weights would make it: every job's score, best first, cut to the size rule (every
// job scoring the cutoff or more, and at least yoursSize).
export function yoursList(signals: number[][], ids: string[], caps: number[], formula: MatchFormula): { id: string; score: number }[] {
  const scored = signals.map((row, i) => {
    const features = Object.fromEntries(FEATURES.map((feature, j) => [feature, row[j]!])) as Record<Feature, number>;
    const chance = chanceOfGoodMatch(formula, features);
    return { id: ids[i]!, chance, score: matchScore(chance, caps[i]) };
  });
  scored.sort((a, b) => b.score - a.score || b.chance - a.chance || (a.id < b.id ? 1 : -1));
  const overCutoff = scored.filter((job) => job.score >= formula.cutoff).length;
  return scored.slice(0, Math.max(formula.minYours, overCutoff)).map(({ id, score }) => ({ id, score }));
}

// Each listed job's place, 0 at the top. Jobs with the same score share the place of the first of them: the list
// can't tell them apart.
export function placesInList(list: { id: string; score: number }[]): Map<string, number> {
  const places = new Map<string, number>();
  const firstPlaceOfScore = new Map<number, number>();
  list.forEach((item, i) => {
    if (!firstPlaceOfScore.has(item.score)) firstPlaceOfScore.set(item.score, i);
    places.set(item.id, firstPlaceOfScore.get(item.score)!);
  });
  return places;
}

const OFF_THE_LIST = Number.MAX_SAFE_INTEGER;

// The mistake score of a list for one person's labelled jobs (lower is better, 0 is perfect): the share of GOOD-BAD
// pairs in the wrong order, plus the share of GOOD-OKAY pairs in the wrong order. A tie counts half a mistake, and a
// mistake whose GOOD job is off the list altogether counts double.
export function mistakeScore(labelled: { id: string; label: Label }[], places: Map<string, number>): number {
  const placeOf = (id: string) => places.get(id) ?? OFF_THE_LIST;
  const goods = labelled.filter((job) => job.label === "GOOD");
  let total = 0;
  for (const other of ["BAD", "OKAY"] as const) {
    const others = labelled.filter((job) => job.label === other);
    let mistakes = 0;
    let pairs = 0;
    for (const good of goods)
      for (const job of others) {
        pairs++;
        const right = placeOf(good.id) < placeOf(job.id) ? 1 : placeOf(good.id) === placeOf(job.id) ? 0.5 : 0;
        const offTheList = placeOf(good.id) === OFF_THE_LIST;
        mistakes += (1 - right) * (offTheList ? 2 : 1);
      }
    if (pairs > 0) total += mistakes / pairs;
  }
  return total;
}

// ---- Keeping learning safe

// The new weights with each number kept within maxMove (0.2: 20%) of the weights in use now, so one retrain can only
// change the ranking a little. A weight in use now of 0 can't move. A sign-limited weight keeps its sign.
export function limitEachMove<T extends Pick<MatchFormula, "startingPoint" | "weights">>(
  next: T,
  now: Pick<MatchFormula, "startingPoint" | "weights">,
  maxMove = 0.2,
): T {
  const withinReach = (value: number, current: number) => {
    const reach = Math.abs(current) * maxMove;
    return Math.min(current + reach, Math.max(current - reach, value));
  };
  const weights = { ...next.weights };
  for (const feature of FEATURES) weights[feature] = withinReach(next.weights[feature], now.weights[feature]);
  return keepSigns({ ...next, startingPoint: withinReach(next.startingPoint, now.startingPoint), weights });
}

// The weights with every sign-limited weight on its side of 0, at least SMALLEST_LIMITED_WEIGHT from it.
export function keepSigns<T extends Pick<MatchFormula, "weights">>(model: T): T {
  const weights = { ...model.weights };
  for (const [feature, sign] of Object.entries(SIGN_LIMITS) as [Feature, "positive" | "negative"][]) {
    if (sign === "positive") weights[feature] = Math.max(SMALLEST_LIMITED_WEIGHT, weights[feature]);
    else weights[feature] = Math.min(-SMALLEST_LIMITED_WEIGHT, weights[feature]);
  }
  return { ...model, weights };
}

// Whether the new weights may replace the ones in use: on every check, their mistake score must be no higher than the
// current weights'. A check with nothing to compare (no pairs) can't vouch for them, so it fails.
export function keepOnlyIfBetter(checks: { name: string; next: number; now: number }[]): { keep: boolean; reasons: string[] } {
  const reasons: string[] = [];
  for (const { name, next, now } of checks) {
    if (!Number.isFinite(next) || !Number.isFinite(now)) reasons.push(`${name}: nothing to compare on`);
    else if (next > now) reasons.push(`${name}: ${next.toFixed(4)} mistakes against ${now.toFixed(4)} with the weights in use`);
  }
  return { keep: reasons.length === 0, reasons };
}

// ---- Learning

interface Pair {
  good: number; // a GOOD job's place in signals
  other: number; // an OKAY or BAD job's place in signals
  weight: number;
}

// Every GOOD-BAD and GOOD-OKAY pair of one person's labelled jobs. Each kind of pair counts 1 in all for the person
// (as mistakeScore counts them), shared out by the two jobs' own weights.
export function pairsToOrder(person: Person): Pair[] {
  const goods = person.labelled.filter((item) => item.label === "GOOD");
  const pairs: Pair[] = [];
  for (const kind of ["BAD", "OKAY"] as const) {
    const others = person.labelled.filter((item) => item.label === kind);
    const ofKind: Pair[] = [];
    for (const good of goods)
      for (const other of others) ofKind.push({ good: good.job, other: other.job, weight: good.weight * other.weight });
    const total = ofKind.reduce((sum, pair) => sum + pair.weight, 0);
    if (total > 0) for (const pair of ofKind) pairs.push({ ...pair, weight: pair.weight / total });
  }
  return pairs;
}

// Signals rescaled so each has an average of 0 and a typical spread of 1 over every job, so weights on signals of
// different sizes (a 0-or-1 flag, a similarity near 0.8) can be held back alike.
interface Rescaling {
  average: number[];
  spread: number[];
}

function rescaling(rows: number[][]): Rescaling {
  const width = rows[0]!.length;
  const average = Array.from({ length: width }, (_, j) => rows.reduce((sum, row) => sum + row[j]!, 0) / rows.length);
  const spread = average.map((mean, j) => Math.sqrt(rows.reduce((sum, row) => sum + (row[j]! - mean) ** 2, 0) / rows.length) || 1);
  return { average, spread };
}

interface PreparedPerson {
  rescaled: Float64Array[]; // each job's rescaled signals
  pairs: Pair[];
}

// The evidence of every job with these (rescaled) weights.
function evidenceOfEveryJob(person: PreparedPerson, weights: number[]): Float64Array {
  const evidence = new Float64Array(person.rescaled.length);
  person.rescaled.forEach((row, i) => {
    let total = 0;
    for (let j = 0; j < weights.length; j++) total += row[j]! * weights[j]!;
    evidence[i] = total;
  });
  return evidence;
}

// The evidence just below Yours (the yoursSize + 1th highest) and which job has it; -Infinity when every job fits.
function evidenceJustBelowYours(evidence: Float64Array, yoursSize: number): { value: number; job: number } {
  if (evidence.length <= yoursSize) return { value: -Infinity, job: -1 };
  const order = Array.from(evidence.keys());
  // Partial sort (quickselect): enough to find the job with exactly yoursSize jobs above it.
  let low = 0;
  let high = order.length - 1;
  while (low < high) {
    const pivot = evidence[order[(low + high) >> 1]!]!;
    let i = low;
    let j = high;
    while (i <= j) {
      while (evidence[order[i]!]! > pivot) i++;
      while (evidence[order[j]!]! < pivot) j--;
      if (i <= j) {
        [order[i], order[j]] = [order[j]!, order[i]!];
        i++;
        j--;
      }
    }
    if (yoursSize <= j) high = j;
    else if (yoursSize >= i) low = i;
    else break;
  }
  const job = order[yoursSize]!;
  return { value: evidence[job]!, job };
}

// How many mistakes these (rescaled) weights make, smoothed, and which way each weight should move to make fewer (its
// "slope": a positive slope means lowering the weight helps). Every pair adds how wrong its order is (squashToChance of
// the other job's evidence lead over the GOOD one, divided by the sharpness), doubled as the GOOD job slips out of
// Yours. Each person counts equally. On top: the restraint, weightRestraint times each weight's squared distance from
// the first guess, and a large push back on a sign-limited weight on the wrong side.
export function smoothedMistakes(
  weights: number[],
  people: PreparedPerson[],
  firstGuess: number[],
  limits: ("positive" | "negative" | null)[],
  { weightRestraint, sharpness, yoursSize }: LearningSettings,
): { value: number; slope: number[] } {
  const width = weights.length;
  const slope = new Array<number>(width).fill(0);
  let value = 0;
  let counted = 0;
  for (const person of people) {
    if (person.pairs.length === 0) continue;
    counted++;
    const evidence = evidenceOfEveryJob(person, weights);
    const belowYours = evidenceJustBelowYours(evidence, yoursSize);
    for (const { good, other, weight } of person.pairs) {
      const goodEvidence = evidence[good]!;
      const wrongOrder = squashToChance((evidence[other]! - goodEvidence) / sharpness);
      const offTheList = belowYours.job === -1 ? 0 : squashToChance((belowYours.value - goodEvidence) / sharpness);
      value += weight * wrongOrder * (1 + offTheList);
      // How each part changes as the weights do (the chain rule of calculus, spelled out per signal).
      const wrongOrderChange = (weight * (1 + offTheList) * wrongOrder * (1 - wrongOrder)) / sharpness;
      const offTheListChange = (weight * wrongOrder * offTheList * (1 - offTheList)) / sharpness;
      const goodSignals = person.rescaled[good]!;
      const otherSignals = person.rescaled[other]!;
      const belowSignals = belowYours.job === -1 ? goodSignals : person.rescaled[belowYours.job]!;
      for (let j = 0; j < width; j++)
        slope[j]! += wrongOrderChange * (otherSignals[j]! - goodSignals[j]!) + offTheListChange * (belowSignals[j]! - goodSignals[j]!);
    }
  }
  const people_ = Math.max(counted, 1);
  value /= people_;
  for (let j = 0; j < width; j++) {
    slope[j] = slope[j]! / people_ + 2 * weightRestraint * (weights[j]! - firstGuess[j]!);
    value += weightRestraint * (weights[j]! - firstGuess[j]!) ** 2;
    const wrongSide = limits[j] === "positive" ? Math.min(0, weights[j]!) : limits[j] === "negative" ? Math.max(0, weights[j]!) : 0;
    value += SIGN_PUSH_BACK * wrongSide ** 2;
    slope[j]! += 2 * SIGN_PUSH_BACK * wrongSide;
  }
  return { value, slope };
}

const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i]!, 0);

// Steps 3 and 4: nudges the weights again and again in the direction that lowers f, until a nudge no longer helps
// (every slope is nearly flat, or a step improves things by almost nothing) or after maxSteps. Each nudge's direction
// remembers the last 10 nudges, so it bends towards the bottom faster than plain downhill steps would (the method is
// known as L-BFGS), and its length is tried and halved until it really lowers f (a "line search").
export function nudgeWeightsTowardsWhatUsersDid(
  f: (weights: number[]) => { value: number; slope: number[] },
  start: number[],
  {
    maxSteps = 300,
    flatEnough = 1e-5,
    tooSmallToMatter = 2.2e-9,
  }: { maxSteps?: number; flatEnough?: number; tooSmallToMatter?: number } = {},
): { weights: number[]; value: number; steps: number } {
  const REMEMBERED_NUDGES = 10;
  let weights = [...start];
  let { value, slope } = f(weights);
  const history: { moved: number[]; slopeChange: number[]; scale: number }[] = [];
  let steps = 0;
  for (; steps < maxSteps; steps++) {
    if (Math.max(...slope.map(Math.abs)) < flatEnough) break;
    let direction = directionFromHistory(slope, history);
    let downhill = dot(slope, direction);
    if (!(downhill < 0)) {
      // The remembered nudges point uphill: forget them and go straight downhill.
      history.length = 0;
      direction = slope.map((v) => -v);
      downhill = dot(slope, direction);
    }
    const next = tryStepLengths(f, weights, value, direction, downhill);
    if (!next) break;
    const moved = next.weights.map((v, i) => v - weights[i]!);
    const slopeChange = next.slope.map((v, i) => v - slope[i]!);
    const curvature = dot(moved, slopeChange);
    if (curvature > 1e-12) {
      history.push({ moved, slopeChange, scale: 1 / curvature });
      if (history.length > REMEMBERED_NUDGES) history.shift();
    }
    const improvement = value - next.value;
    weights = next.weights;
    value = next.value;
    slope = next.slope;
    if (improvement <= tooSmallToMatter * Math.max(Math.abs(value), Math.abs(value + improvement), 1)) {
      steps++;
      break;
    }
  }
  return { weights, value, steps };
}

// The direction of the next nudge: downhill, bent by how the slope changed over the remembered nudges.
function directionFromHistory(slope: number[], history: { moved: number[]; slopeChange: number[]; scale: number }[]): number[] {
  const q = [...slope];
  const amounts: number[] = [];
  for (let k = history.length - 1; k >= 0; k--) {
    const { moved, slopeChange, scale } = history[k]!;
    const amount = scale * dot(moved, q);
    amounts[k] = amount;
    for (let i = 0; i < q.length; i++) q[i]! -= amount * slopeChange[i]!;
  }
  const last = history.at(-1);
  const size = last
    ? dot(last.moved, last.slopeChange) / dot(last.slopeChange, last.slopeChange)
    : 1 / Math.max(1, Math.sqrt(dot(slope, slope)));
  for (let i = 0; i < q.length; i++) q[i]! *= size;
  for (let k = 0; k < history.length; k++) {
    const { moved, slopeChange, scale } = history[k]!;
    const back = scale * dot(slopeChange, q);
    for (let i = 0; i < q.length; i++) q[i]! += moved[i]! * (amounts[k]! - back);
  }
  return q.map((v) => -v);
}

// Tries step lengths along the direction until one lowers f enough without overshooting (lengthening while the slope
// is still steep, halving after going too far). The weights it lands on, or null when no length works.
function tryStepLengths(
  f: (weights: number[]) => { value: number; slope: number[] },
  weights: number[],
  value: number,
  direction: number[],
  downhill: number,
): { weights: number[]; value: number; slope: number[] } | null {
  let tooShort = 0;
  let tooLong = Infinity;
  let length = 1;
  let best: { weights: number[]; value: number; slope: number[] } | null = null;
  for (let tries = 0; tries < 50; tries++) {
    const candidate = weights.map((v, i) => v + length * direction[i]!);
    const result = f(candidate);
    const loweredEnough = result.value <= value + 1e-4 * length * downhill && Number.isFinite(result.value);
    if (!loweredEnough) tooLong = length;
    else if (dot(result.slope, direction) < 0.9 * downhill) {
      tooShort = length; // still steeply downhill: a longer step would do better
      best = { weights: candidate, ...result };
    } else return { weights: candidate, ...result };
    length = tooLong === Infinity ? 2 * tooShort : (tooShort + tooLong) / 2;
  }
  return best;
}

// The first guess (step 0): the weights that best predict each label on its own, GOOD as 1 and BAD as 0 (OKAY half
// of each), the standard way of fitting a chance (logistic regression), solved by Newton's method. Each signal is
// rescaled first, so the restraint holds every weight back alike; the starting point isn't held back. Returns the
// starting point and weights on the signals as they are.
export function fitChanceOfGood(
  examples: { signals: number[]; good: 0 | 1; weight: number }[],
  restraint: number,
): { startingPoint: number; weights: number[] } {
  if (examples.length === 0) throw new Error("no examples to learn from");
  const { average, spread } = rescaling(examples.map((e) => e.signals));
  const rows = examples.map((e) => [1, ...e.signals.map((v, j) => (v - average[j]!) / spread[j]!)]);
  const size = average.length + 1;
  const holdBack = Array.from({ length: size }, (_, j) => (j === 0 ? 0 : restraint));
  const fitted = new Array<number>(size).fill(0);
  for (let step = 0; step < 100; step++) {
    const slope = fitted.map((b, j) => holdBack[j]! * b);
    const curve = Array.from({ length: size }, (_, j) => Array.from({ length: size }, (_, k) => (j === k ? holdBack[j]! : 0)));
    examples.forEach((example, i) => {
      const row = rows[i]!;
      const chance = squashToChance(dot(row, fitted));
      const miss = example.weight * (chance - example.good);
      const certainty = example.weight * chance * (1 - chance);
      for (let j = 0; j < size; j++) {
        slope[j]! += miss * row[j]!;
        for (let k = 0; k <= j; k++) curve[j]![k]! += certainty * row[j]! * row[k]!;
      }
    });
    for (let j = 0; j < size; j++) for (let k = j + 1; k < size; k++) curve[j]![k] = curve[k]![j]!;
    const change = solveLinear(curve, slope);
    change.forEach((c, j) => (fitted[j]! -= c));
    if (Math.max(...change.map(Math.abs)) < 1e-10) break;
  }
  const weights = fitted.slice(1).map((b, j) => b / spread[j]!);
  return { startingPoint: fitted[0]! - weights.reduce((sum, w, j) => sum + w * average[j]!, 0), weights };
}

// Solves the equations a x = b (Gaussian elimination, largest pivot first).
function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    if (Math.abs(m[pivot]![col]!) < 1e-300) throw new Error("can't solve: give a restraint above 0");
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

// The labelled jobs as examples for fitChanceOfGood, on the signals signalsOf gives: GOOD 1, BAD 0, and OKAY half of
// each.
function buildTrainingExamples(people: Person[], signalsOf: (person: Person, job: number) => number[]) {
  return people.flatMap((person) =>
    person.labelled.flatMap(({ job, label, weight }) => {
      const signals = signalsOf(person, job);
      if (label === "OKAY")
        return [
          { signals, good: 1 as const, weight: OKAY_COUNTS_AS_GOOD * weight },
          { signals, good: 0 as const, weight: (1 - OKAY_COUNTS_AS_GOOD) * weight },
        ];
      return [{ signals, good: label === "GOOD" ? (1 as const) : (0 as const), weight }];
    }),
  );
}

// Learns a starting point and weights from people's labelled jobs (the steps at the top of the file):
//   0. a first guess, from each label on its own (fitChanceOfGood);
//   1-4. nudged until the labelled jobs are ranked in as few wrong orders as possible, Yours's cut-off included, held
//        near the first guess by the weight-restraint and with sign-limited weights kept on their side;
//   finally, the size of the weights is set so each job's chance (squashToChance of its evidence) matches how often jobs
//   like it are GOOD, since the chance picks how many jobs reach the cutoff for Yours.
export function learnWeights(people: Person[], settings: LearningSettings): Pick<MatchFormula, "startingPoint" | "weights"> {
  const allJobs = people.flatMap((person) => person.signals);
  if (allJobs.length === 0 || people.every((person) => person.labelled.length === 0)) throw new Error("no labelled jobs to learn from");
  const { average, spread } = rescaling(allJobs);
  const prepared: PreparedPerson[] = people.map((person) => ({
    rescaled: person.signals.map((row) => Float64Array.from(row, (v, j) => (v - average[j]!) / spread[j]!)),
    pairs: pairsToOrder(person),
  }));
  const limits = FEATURES.map((feature) => SIGN_LIMITS[feature] ?? null);

  // 0. The first guess, each example's weight scaled so they average 1.
  const examples = buildTrainingExamples(people, (person, job) => person.signals[job]!);
  const averageWeight = examples.reduce((sum, e) => sum + e.weight, 0) / examples.length;
  const guess = fitChanceOfGood(
    examples.map((e) => ({ ...e, weight: e.weight / averageWeight })),
    FIRST_GUESS_RESTRAINT,
  );
  const firstGuess = guess.weights.map((w, j) => w * spread[j]!);

  // 1-4. Nudge.
  const nudged = nudgeWeightsTowardsWhatUsersDid((w) => smoothedMistakes(w, prepared, firstGuess, limits, settings), firstGuess).weights;
  const direction = nudged.map((w, j) => w / spread[j]!);

  // Size: one number scales every weight and the starting point is refitted, so the evidence's size gives a fair chance.
  const sizing = fitChanceOfGood(
    buildTrainingExamples(people, (person, job) => [dot(person.signals[job]!, direction)]),
    CHANCE_FIT_RESTRAINT,
  );
  const scale = sizing.weights[0]!;
  const weights = Object.fromEntries(FEATURES.map((feature, j) => [feature, direction[j]! * scale])) as Record<Feature, number>;
  return keepSigns({ startingPoint: sizing.startingPoint, weights });
}
