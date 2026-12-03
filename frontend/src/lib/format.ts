import type { Level } from "../api/profile";

export function levelLabel(level: Level): string {
  return level[0]!.toUpperCase() + level.slice(1);
}

export function initialsOf(name: string | null | undefined, fallback: string): string {
  const words = (name ?? "").split(/\s+/).filter(Boolean);
  const letters = words
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("");
  return letters || fallback;
}

export function thousandsPlus(n: number): string {
  if (n < 1000) return n.toLocaleString("en-AU");
  const roundedDown = Math.floor(n / 1000) * 1000;
  return `${roundedDown.toLocaleString("en-AU")}+`;
}

export function datesText(start: string | null, end: string | null): string {
  if (!start && !end) return "";
  return `${start ?? ""} – ${end ?? "present"}`.trim();
}

export function sameRoles(a: string[], b: string[]): boolean {
  const key = (list: string[]) => {
    const normalised = new Set(list.map((role) => role.trim().toLowerCase()));
    return [...normalised].sort().join("\n");
  };
  return key(a) === key(b);
}

const DAY_MONTH = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "Australia/Sydney" });

// "4 Dec": the day someone marked a job applied, in Sydney time.
export function dayMonth(iso: string): string {
  return DAY_MONTH.format(new Date(iso));
}
