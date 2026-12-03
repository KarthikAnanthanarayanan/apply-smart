// How a user's titles pick the jobs a run scores: each title takes its nearest jobs by the cosine similarity of their
// title embeddings, at least MATCH_CUTOFF similar, lowering that in CUTOFF_STEP steps to MATCH_FLOOR while it has fewer
// than its share of the run's places.
export const MATCH_CUTOFF = 0.75;
export const MATCH_FLOOR = 0.6;
export const CUTOFF_STEP = 0.05;
// Jobs a run tops up to from any title's next nearest, at or above MATCH_FLOOR, when its titles found fewer.
export const MIN_SCORED_JOBS = 100;

// A job one title found, as title_candidates returns it.
export interface FoundJob {
  id: string;
  similarity: number;
}

export type Picked<T extends FoundJob> = T & { matched_title: string };

export interface TitlePick {
  title: string;
  share: number;
  picked: number; // before merging with the other titles' jobs
  cutoff: number; // where its cut-off ended
}

export interface Selection<T extends FoundJob> {
  jobs: Picked<T>[]; // most similar first
  titles: TitlePick[];
  toppedUp: number;
  lowest: number | null; // the least similar job picked
}

// MATCH_CUTOFF, then each step down to MATCH_FLOOR, in hundredths so 0.75 - 3 * 0.05 is 0.6 exactly.
const CUTOFFS = Array.from(
  { length: Math.round((MATCH_CUTOFF - MATCH_FLOOR) / CUTOFF_STEP) + 1 },
  (_, i) => Math.round((MATCH_CUTOFF - i * CUTOFF_STEP) * 100) / 100,
);

// Picks up to budget jobs from what each title found (nearest first, none below MATCH_FLOOR): budget split evenly
// across the titles, each job kept once with its highest similarity and the title that gave it, then topped up to
// min(MIN_SCORED_JOBS, budget) from any title's next nearest.
export function selectCandidates<T extends FoundJob>(found: Map<string, T[]>, budget: number, min = MIN_SCORED_JOBS): Selection<T> {
  const titles = [...found.keys()];
  if (titles.length === 0 || budget <= 0) return { jobs: [], titles: [], toppedUp: 0, lowest: null };

  const merged = new Map<string, Picked<T>>();
  const keep = (job: T, title: string) => {
    const kept = merged.get(job.id);
    if (!kept || job.similarity > kept.similarity) merged.set(job.id, { ...job, matched_title: title });
  };

  const picks = titles.map((title, i) => {
    const share = Math.floor(budget / titles.length) + (i < budget % titles.length ? 1 : 0);
    const jobs = found.get(title)!;
    let cutoff = CUTOFFS[0]!;
    let picked = jobs.filter((job) => job.similarity >= cutoff).slice(0, share);
    for (const lower of CUTOFFS.slice(1)) {
      if (picked.length >= share) break;
      cutoff = lower;
      picked = jobs.filter((job) => job.similarity >= cutoff).slice(0, share);
    }
    for (const job of picked) keep(job, title);
    return { title, share, picked: picked.length, cutoff };
  });

  const target = Math.min(min, budget);
  let toppedUp = 0;
  if (merged.size < target) {
    const next = titles
      .flatMap((title) => found.get(title)!.map((job) => ({ job, title })))
      .filter(({ job }) => job.similarity >= MATCH_FLOOR && !merged.has(job.id))
      .sort((a, b) => b.job.similarity - a.job.similarity);
    for (const { job, title } of next) {
      if (merged.size >= target) break;
      if (merged.has(job.id)) continue;
      merged.set(job.id, { ...job, matched_title: title });
      toppedUp++;
    }
  }

  const jobs = [...merged.values()].sort((a, b) => b.similarity - a.similarity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { jobs, titles: picks, toppedUp, lowest: jobs.at(-1)?.similarity ?? null };
}

// One line for a run's log: each title's jobs and where its cut-off ended, the top-ups and the lowest similarity used.
export function describeSelection(selection: Selection<FoundJob>): string {
  const titles = selection.titles.map((t) => `"${t.title}" ${t.picked}/${t.share} at ${t.cutoff.toFixed(2)}`).join(", ");
  const lowest = selection.lowest === null ? "none" : selection.lowest.toFixed(3);
  return `${titles || "no embedded titles"}; ${selection.toppedUp} topped up; lowest similarity ${lowest}`;
}
