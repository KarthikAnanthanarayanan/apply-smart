const CIRCUMFERENCE = 188.5;

export function ringOffset(score: number): string {
  return `${CIRCUMFERENCE - (score / 100) * CIRCUMFERENCE}`;
}
