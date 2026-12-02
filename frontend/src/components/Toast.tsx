export function Toast({ text }: { text: string }) {
  return (
    <div
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: "calc(84px + env(safe-area-inset-bottom, 0px))",
        zIndex: 55,
        display: "flex",
        justifyContent: "center",
        padding: "0 16px",
        pointerEvents: "none",
      }}
    >
      <div className="lp-toast" role="status">
        {text}
      </div>
    </div>
  );
}
