interface Counts {
  count: number;
  more: boolean;
  ready: boolean;
  filtersActive: boolean;
  totalJobs: number | null;
}

const au = (n: number) => n.toLocaleString("en-AU");

export function countText({ count, more, ready, filtersActive, totalJobs }: Counts): string {
  if (ready) {
    const noun = count === 1 && !more ? "role" : "roles";
    return `${count}${more ? "+" : ""} ${noun} · best match first`;
  }
  const total = au(totalJobs ?? count);
  if (filtersActive) return `${au(count)} of ${total} roles shown`;
  return `Showing the newest of ${total} roles`;
}

export function replyText({ count, more, ready }: Pick<Counts, "count" | "more" | "ready">): string {
  if (count === 0) return "I couldn’t find a role that fits all of that yet. Try loosening one part below.";
  const found = count === 1 && !more ? "Here’s 1 role that fits." : `Here are ${au(count)}${more ? "+" : ""} roles that fit.`;
  return ready ? `${found} Your best matches are first.` : found;
}
