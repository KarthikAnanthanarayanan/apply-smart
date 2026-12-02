import type { Level } from "./api";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const RESUME_ACCEPT =
  ".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const STATES = [
  "New South Wales",
  "Victoria",
  "Queensland",
  "Western Australia",
  "South Australia",
  "Tasmania",
  "Australian Capital Territory",
  "Northern Territory",
];

export function fileProblem(file: { name: string; size: number }): string | null {
  if (!/\.(pdf|doc|docx)$/i.test(file.name)) return "That file isn’t a PDF or Word document.";
  if (file.size > MAX_FILE_BYTES) return "That file is over 10 MB. Try a smaller PDF.";
  return null;
}

export function levelLabel(level: Level): string {
  return level[0]!.toUpperCase() + level.slice(1);
}

export function initialsOf(name: string | null | undefined, fallback: string): string {
  const letters = (name ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("");
  return letters || fallback;
}

export function thousandsPlus(n: number): string {
  if (n < 1000) return n.toLocaleString("en-AU");
  return `${(Math.floor(n / 1000) * 1000).toLocaleString("en-AU")}+`;
}

export function ringOffset(score: number): string {
  return `${188.5 - (score / 100) * 188.5}`;
}

export function datesText(start: string | null, end: string | null): string {
  if (!start && !end) return "";
  return `${start ?? ""} – ${end ?? "present"}`.trim();
}

export function sameRoles(a: string[], b: string[]): boolean {
  const key = (list: string[]) => [...new Set(list.map((role) => role.trim().toLowerCase()))].sort().join("\n");
  return key(a) === key(b);
}

export function stillMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}
