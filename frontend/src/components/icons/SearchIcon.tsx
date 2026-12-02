export function SearchIcon({ size = 18, strokeWidth = 2, slate = false }: { size?: number; strokeWidth?: number; slate?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={slate ? undefined : "currentColor"}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={slate ? { stroke: "var(--slate)" } : undefined}
    >
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  );
}
