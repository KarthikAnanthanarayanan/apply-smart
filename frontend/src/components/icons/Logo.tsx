export function Logo({ accent = "var(--brand)" }: { accent?: string }) {
  return (
    <svg width="32" height="32" viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="16" style={{ fill: accent }} />
      <path d="M10 52L32 18L54 52Z" style={{ fill: "var(--surface)" }} />
      <path d="M32 18V8" fill="none" strokeWidth="3.5" strokeLinecap="round" style={{ stroke: "var(--surface)" }} />
      <path d="M32 8h11l-3 4 3 4H32z" style={{ fill: "var(--surface)" }} />
    </svg>
  );
}
