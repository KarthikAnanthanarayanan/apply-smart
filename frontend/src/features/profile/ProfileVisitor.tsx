import type { ChangeEvent } from "react";
import { ChooseResumeButton } from "../upload/ChooseResumeButton";
import type { DropZone } from "../upload/useDropZone";

export function ProfileVisitor({ onFile, drop }: { onFile: (event: ChangeEvent<HTMLInputElement>) => void; drop: DropZone }) {
  return (
    <>
      <section
        aria-labelledby="pv-h"
        style={{ position: "relative", zIndex: 2, maxWidth: 760, margin: "0 auto", padding: "0 var(--gutter)" }}
      >
        <div
          className="lp-card"
          onDragOver={drop.onDragOver}
          onDragLeave={drop.onDragLeave}
          onDrop={drop.onDrop}
          style={{ borderColor: drop.dragOver ? "var(--brand)" : "var(--line)" }}
        >
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14, textAlign: "center" }}>
            <h1 id="pv-h" className="lp-title">
              All we need is your resume.
            </h1>
            <div style={{ marginTop: 8, display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
              <ChooseResumeButton onFile={onFile} />
            </div>
          </div>
        </div>
      </section>
      <div style={{ height: 120 }} />
    </>
  );
}
