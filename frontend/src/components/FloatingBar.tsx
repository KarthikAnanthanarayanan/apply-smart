import type { CSSProperties, ReactNode } from "react";

const dock: CSSProperties = {
  position: "fixed",
  left: 0,
  right: 0,
  bottom: "calc(16px + env(safe-area-inset-bottom, 0px))",
  zIndex: 45,
  display: "flex",
  justifyContent: "center",
  padding: "0 12px",
  pointerEvents: "none",
};

interface Props {
  label: string;
  text: string;
  maxWidth?: number;
  children: ReactNode;
}

export function FloatingBar({ label, text, maxWidth, children }: Props) {
  return (
    <div style={dock}>
      <div className="lp-bar" role="region" aria-label={label} style={maxWidth ? { maxWidth } : undefined}>
        <span style={{ flex: "1 1 auto", minWidth: 0, fontSize: 15, fontWeight: 600 }}>{text}</span>
        {children}
      </div>
    </div>
  );
}
