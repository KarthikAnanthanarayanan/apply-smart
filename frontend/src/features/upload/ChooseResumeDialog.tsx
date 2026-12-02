import type { ChangeEvent } from "react";
import { DialogBadge } from "../../components/DialogBadge";
import { ChooseResumeButton } from "./ChooseResumeButton";

export interface ChooseState {
  kind: "choose";
  reason: string;
  error: string;
}

const DEFAULT_REASON = "Every job gets a match score, the reasons it fits you, and what to check before applying.";

export function ChooseResumeDialog({ state, onFile }: { state: ChooseState; onFile: (event: ChangeEvent<HTMLInputElement>) => void }) {
  return (
    <>
      <DialogBadge />
      <h2 id="m-h" className="lp-mtitle">
        Add your resume
      </h2>
      <p style={{ margin: 0, maxWidth: 380, fontSize: 15, lineHeight: 1.5, color: "var(--slate)" }}>{state.reason || DEFAULT_REASON}</p>
      <div style={{ marginTop: 6 }}>
        <ChooseResumeButton onFile={onFile} autoFocus />
      </div>
      <span style={{ fontSize: 13, color: "var(--slate)" }}>PDF or Word, up to 10 MB</span>
      {state.error && (
        <p role="alert" style={{ margin: 0, fontSize: 15, fontWeight: 500, color: "var(--navy)" }}>
          {state.error}
        </p>
      )}
    </>
  );
}
