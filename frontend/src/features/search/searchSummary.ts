interface Counts {
  count: number;
  more: boolean;
  ready: boolean;
  applied?: boolean;
  filtersActive: boolean;
  totalJobs: number | null;
}

const au = (n: number) => n.toLocaleString("en-AU");

export function countText({ count, more, ready, applied = false, filtersActive, totalJobs }: Counts): string {
  if (ready) {
    const noun = count === 1 && !more ? "role" : "roles";
    return `${count}${more ? "+" : ""} ${noun} · ${applied ? "most recently applied first" : "best match first"}`;
  }
  const total = au(totalJobs ?? count);
  if (filtersActive) return `${au(count)} of ${total} roles shown`;
  return `Showing recent entry-level roles first, then the newest of ${total} roles`;
}
