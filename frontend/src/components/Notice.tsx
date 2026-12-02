import type { ReactNode } from "react";

interface Props {
  title: string;
  text: ReactNode;
  alert?: boolean;
  textMaxWidth?: number;
  children?: ReactNode;
}

export function Notice({ title, text, alert = false, textMaxWidth, children }: Props) {
  return (
    <div
      role={alert ? "alert" : undefined}
      style={{
        background: "var(--surface)",
        border: "1.5px dashed var(--line)",
        borderRadius: "var(--r-lg)",
        padding: "36px 24px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 10,
        textAlign: "center",
      }}
    >
      <h3 style={{ margin: 0, fontFamily: "Figtree, Inter, system-ui, sans-serif", fontWeight: 700, fontSize: 18, color: "var(--ink)" }}>
        {title}
      </h3>
      <p style={{ margin: 0, fontSize: 15, color: "var(--slate)", maxWidth: textMaxWidth }}>{text}</p>
      {children}
    </div>
  );
}
