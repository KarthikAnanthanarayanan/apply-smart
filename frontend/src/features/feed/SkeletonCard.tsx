export function SkeletonCard() {
  return (
    <div aria-hidden="true" className="lp-skel-card">
      <div className="lp-head">
        <div className="lp-skel" style={{ flex: "0 0 72px", height: 72, borderRadius: "var(--r-md)" }} />
        <div style={{ flex: "1 1 0%", display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
          <div className="lp-skel" style={{ width: "58%", height: 18 }} />
          <div className="lp-skel" style={{ width: "34%", height: 13 }} />
        </div>
        <div className="lp-skel" style={{ width: 92, height: 44, borderRadius: "var(--r-md)" }} />
      </div>
      <div className="lp-notes">
        <div className="lp-skel" style={{ flex: "1 1 260px", height: 92, borderRadius: "var(--r-md)" }} />
        <div className="lp-skel" style={{ flex: "1 1 260px", height: 92, borderRadius: "var(--r-md)" }} />
      </div>
    </div>
  );
}
