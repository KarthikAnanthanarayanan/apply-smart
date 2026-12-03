// How a user's titles pick the jobs a run scores, by the cosine similarity of their title embeddings: each title takes
// every ungraded open job at least MATCH_CUTOFF similar, however many, and when that's fewer than its share of
// MIN_CANDIDATES (split evenly across the titles) lowers its cut-off in CUTOFF_STEP steps to fill its share.
export const MATCH_CUTOFF = 0.75;
export const CUTOFF_STEP = 0.05;
export const MIN_CANDIDATES = 250;

// A job one title found, as title_candidates returns it.
export interface FoundJob {
  id: string;
  similarity: number;
}

export type Picked<T extends FoundJob> = T & { matched_title: string };

export interface TitlePick {
  title: string;
  share: number; // the fewest it takes while ungraded jobs are left
  picked: number; // before merging with the other titles' jobs
  cutoff: number; // where its cut-off ended
}

export interface Selection<T extends FoundJob> {
  jobs: Picked<T>[]; // most similar first
  titles: TitlePick[];
}

// Each title's share of places: an even split, the first titles taking one more each for the remainder.
export function titleShares(titles: string[], places: number): Map<string, number> {
  const each = titles.length === 0 ? 0 : Math.floor(places / titles.length);
  return new Map(titles.map((title, i) => [title, each + (i < places % titles.length ? 1 : 0)]));
}

// Picks each title's jobs from what it found (every job at least MATCH_CUTOFF similar, and at least its share of its
// nearest, nearest first): all of those at MATCH_CUTOFF or more when that fills its share; otherwise its share of the
// nearest, the cut-off stepped down to the last of them. A job more than one title found is kept once, with its highest
// similarity and the title that gave it.
export function selectCandidates<T extends FoundJob>(found: Map<string, T[]>, places = MIN_CANDIDATES): Selection<T> {
  const merged = new Map<string, Picked<T>>();
  const picks: TitlePick[] = [];
  for (const [title, share] of titleShares([...found.keys()], places)) {
    const jobs = found.get(title)!;
    // In hundredths, so 0.75 - 3 * 0.05 is 0.60 exactly.
    let cutoff = Math.round(MATCH_CUTOFF * 100);
    const atCutoff = () => jobs.filter((job) => job.similarity >= cutoff / 100);
    while (atCutoff().length < share && jobs.some((job) => job.similarity < cutoff / 100)) cutoff -= Math.round(CUTOFF_STEP * 100);
    const picked = cutoff === Math.round(MATCH_CUTOFF * 100) ? atCutoff() : atCutoff().slice(0, share);
    for (const job of picked) {
      const kept = merged.get(job.id);
      if (!kept || job.similarity > kept.similarity) merged.set(job.id, { ...job, matched_title: title });
    }
    picks.push({ title, share, picked: picked.length, cutoff: cutoff / 100 });
  }
  const jobs = [...merged.values()].sort((a, b) => b.similarity - a.similarity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { jobs, titles: picks };
}

// One line for a run's log: each title's jobs taken of its share and where its cut-off ended.
export function describeSelection(selection: Selection<FoundJob>): string {
  return selection.titles.map((t) => `"${t.title}" ${t.picked}/${t.share} at ${t.cutoff.toFixed(2)}`).join(", ") || "no embedded titles";
}
