import { firstName } from "../../lib/jobText";

const number = (n: number) => n.toLocaleString("en-AU");

interface Headline {
  ready: boolean; // a confirmed profile
  scoring: boolean; // a scoring run is going
  name: string;
  totalJobs: number | null; // open jobs, from /stats
  graded: number; // jobs graded so far in this run
  yours: number; // jobs in Yours
}

// The lines the Jobs headline types in turn. The first is the steady one: screen readers and reduced motion get only it.
export function headlineLines({ ready, scoring, name, totalJobs, graded, yours }: Headline): string[] {
  if (!ready)
    return ["The best side of the job market", "Grad roles, ranked for you", "Internships worth your time", "Jobs straight from employers"];
  if (scoring)
    return [
      totalJobs ? `Reading ${number(totalJobs)} jobs for you` : "Reading every open job for you",
      "Matching each one to your profile",
      "Putting your best fits first",
      graded ? `${number(graded)} ${graded === 1 ? "match" : "matches"} found so far` : "Finding your first matches",
    ];
  const first = firstName(name);
  return [
    first ? `${first}, your jobs are ranked and ready` : "Your jobs are ranked and ready",
    ...(yours ? [`${number(yours)} ${yours === 1 ? "job" : "jobs"} worth applying to`] : []),
    "New roles land every night",
  ];
}

// A change of state starts the headline again from its first line; a changed count waits for its line to come round.
export function headlineState({ ready, scoring }: Pick<Headline, "ready" | "scoring">): string {
  if (!ready) return "visitor";
  return scoring ? "scoring" : "ready";
}
