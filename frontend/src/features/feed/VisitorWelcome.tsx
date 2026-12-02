import type { Ref } from "react";
import type { DropZone } from "../upload/useDropZone";

interface Props {
  cardRef: Ref<HTMLDivElement>;
  drop: DropZone;
  jobsRead: string;
  employers: string;
  onCreate: () => void;
}

export function VisitorWelcome({ cardRef, drop, jobsRead, employers, onCreate }: Props) {
  return (
    <section aria-labelledby="up-h" style={{ position: "relative", zIndex: 2, maxWidth: 760, margin: "0 auto", padding: "0 20px" }}>
      <div
        className="lp-card"
        ref={cardRef}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
        style={{ borderColor: drop.dragOver ? "var(--brand)" : "var(--line)" }}
      >
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14, textAlign: "center" }}>
          <h1 id="up-h" className="lp-title">
            Your next climb starts here.
          </h1>
          <p className="lp-lede">
            Every night our AI reads{" "}
            <strong style={{ color: "var(--navy)" }}>
              {jobsRead} jobs from {employers} employers
            </strong>{" "}
            and ranks each one against{" "}
            <span
              style={{
                color: "var(--navy)",
                fontWeight: 700,
                textDecoration: "underline",
                textDecorationColor: "var(--line)",
                textDecorationThickness: "2.5px",
                textUnderlineOffset: 4,
              }}
            >
              your
            </span>{" "}
            profile.
          </p>
          <div style={{ marginTop: 4, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
            <button
              type="button"
              className="lp-choose"
              onClick={onCreate}
              style={{ minHeight: 52, padding: "0 26px", fontSize: 15, border: 0, background: "var(--brand)" }}
            >
              Create my profile
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
