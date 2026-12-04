const number = (n: number) => n.toLocaleString("en-AU");

interface Headline {
  ready: boolean; // a confirmed profile
  scoring: boolean; // a scoring run is going
  totalJobs: number | null; // open jobs, from /stats
  graded: number; // jobs graded so far in this run
}

// The lines the Jobs headline types in turn. It settles on the last line, except while scoring, when it keeps going.
export function headlineLines({ ready, scoring, totalJobs, graded }: Headline): string[] {
  if (!ready)
    return ["Straight from Aus employers", "The best side of the job market", "Shortlisted for you", "Your next role starts here"];
  if (scoring)
    return [
      totalJobs ? `Reading ${number(totalJobs)} jobs for you` : "Reading every open job for you",
      "Matching each one to your profile",
      "Putting your best fits first",
      graded ? `${number(graded)} ${graded === 1 ? "match" : "matches"} found so far` : "Finding your first matches",
    ];
  return [
    "Your shortlist is ready",
    "Every Australian job",
    "Every Australian internship",
    "Jobs shortlisted for you",
    "Your shortlist is ready",
  ];
}

// A change of state starts the headline again from its first line; a changed count waits for its line to come round.
export function headlineState({ ready, scoring }: Pick<Headline, "ready" | "scoring">): string {
  if (!ready) return "visitor";
  return scoring ? "scoring" : "ready";
}
