const SPARK_BIG = "M12 2.5l1.9 5.6 5.6 1.9-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9z";
const SPARK_SMALL = "M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z";

export function Sparkles({ size, className, animated = false }: { size: number; className?: string; animated?: boolean }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path className={animated ? "lp-tw1" : undefined} d={SPARK_BIG} style={{ fill: animated ? "currentColor" : "var(--brand)" }} />
      <path className={animated ? "lp-tw2" : undefined} d={SPARK_SMALL} style={{ fill: animated ? "currentColor" : "var(--brand)" }} />
    </svg>
  );
}
