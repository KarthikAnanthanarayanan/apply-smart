// How a user's titles pick their shortlist, the jobs their runs grade, by the cosine similarity of title embeddings:
// each title takes every job at least MATCH_CUTOFF similar, however many, and its nearest up to its share of
// MIN_CANDIDATES (split evenly across the titles). Where titles found the same jobs and the shortlist holds fewer than
// MIN_CANDIDATES, they take their next nearest in turn until it holds that many. Jobs the user already has a match for
// count: a shortlist stays the same from run to run until jobs come or go, and a run grades only its jobs that are new.
export const MATCH_CUTOFF = 0.75;
export const MIN_CANDIDATES = 250;

// A job one title found, as title_candidates returns it: every job at least MATCH_CUTOFF similar and at least
// MIN_CANDIDATES of the nearest, nearest first.
export interface FoundJob {
  id: string;
  similarity: number;
  graded: boolean; // the user has a match for it
}

type Picked<T extends FoundJob> = T & { matched_title: string };

interface TitlePick {
  title: string;
  share: number;
  picked: number; // of its jobs, nearest first, before merging with the other titles'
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

// A job more than one title found is kept once, with its highest similarity and the title that gave it.
export function selectCandidates<T extends FoundJob>(found: Map<string, T[]>, places = MIN_CANDIDATES): Selection<T> {
  const merged = new Map<string, Picked<T>>();
  const take = (title: string, job: T) => {
    const kept = merged.get(job.id);
    if (!kept || job.similarity > kept.similarity) merged.set(job.id, { ...job, matched_title: title });
  };
  const picks: TitlePick[] = [];
  for (const [title, share] of titleShares([...found.keys()], places)) {
    const jobs = found.get(title)!;
    let picked = 0;
    while (picked < jobs.length && (picked < share || jobs[picked]!.similarity >= MATCH_CUTOFF)) take(title, jobs[picked++]!);
    picks.push({ title, share, picked });
  }
  // Topping up: each title in turn takes its next nearest job not on the shortlist yet.
  for (let added = true; added && merged.size < places; ) {
    added = false;
    for (const pick of picks) {
      if (merged.size >= places) break;
      const jobs = found.get(pick.title)!;
      while (pick.picked < jobs.length && merged.has(jobs[pick.picked]!.id)) take(pick.title, jobs[pick.picked++]!);
      if (pick.picked < jobs.length) {
        take(pick.title, jobs[pick.picked++]!);
        added = true;
      }
    }
  }
  const jobs = [...merged.values()].sort((a, b) => b.similarity - a.similarity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { jobs, titles: picks };
}

// One line for a run's log: how far down its jobs each title went, of its share.
export function describeSelection(selection: Selection<FoundJob>): string {
  return selection.titles.map((t) => `"${t.title}" ${t.picked} (share ${t.share})`).join(", ") || "no title's jobs loaded";
}
