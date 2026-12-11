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

// "4 Dec": the day someone marked a job applied, in Sydney time.
export const dayMonth = (iso: string) =>
  new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "Australia/Sydney" }).format(new Date(iso));
