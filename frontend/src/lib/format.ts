// "12,345": a count as it reads in Australia.
export const number = (n: number) => n.toLocaleString("en-AU");

export function initialsOf(name: string | null | undefined, fallback: string): string {
  const words = (name ?? "").split(/\s+/).filter(Boolean);
  const letters = words
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("");
  return letters || fallback;
}

const DAY_MONTH = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "Australia/Sydney" });

// "4 Dec": the day someone marked a job applied, in Sydney time.
export function dayMonth(iso: string): string {
  return DAY_MONTH.format(new Date(iso));
}
