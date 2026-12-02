import type { ChangeEvent } from "react";
import { UploadIcon } from "../../components/icons/UploadIcon";
import { ChooseResumeButton } from "../upload/ChooseResumeButton";
import { RESUME_ACCEPT } from "../upload/resumeFile";
import { cardHead, cardTitle } from "./cardStyles";
import { FileBadge } from "./FileBadge";

interface Props {
  hasResume: boolean;
  fileName: string | null;
  justRead: boolean;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
}

export function ResumeCard({ hasResume, fileName, justRead, onFile }: Props) {
  return (
    <section className="lp-pcard">
      <div style={cardHead}>
        <div style={{ minWidth: 0 }}>
          <h2 style={cardTitle}>Your resume</h2>
        </div>
      </div>
      {hasResume ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "14px 16px",
            padding: "14px 16px",
            border: "1px solid var(--line)",
            borderRadius: "var(--r-md)",
            background: "var(--surface)",
          }}
        >
          <FileBadge fileName={fileName} />
          <div style={{ flex: "1 1 200px", minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ fontWeight: 600, fontSize: 15, color: "var(--ink)", overflowWrap: "anywhere" }}>
              {fileName ?? "Your resume"}
            </span>
            <span style={{ fontSize: 13, color: "var(--slate)" }}>
              {justRead ? "Read just now · your profile was filled in from it" : "Your profile was filled in from it"}
            </span>
          </div>
          <label className="lp-ghost" style={{ cursor: "pointer", position: "relative", gap: 8 }}>
            <UploadIcon />
            Replace
            <input type="file" accept={RESUME_ACCEPT} className="lp-file" onChange={onFile} />
          </label>
        </div>
      ) : (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px 16px",
            padding: "16px 18px",
            borderRadius: "var(--r-md)",
            background: "var(--tint)",
            border: "1px solid var(--line)",
          }}
        >
          <p style={{ margin: 0, flex: "1 1 260px", fontSize: 15, lineHeight: 1.5, color: "var(--ink)" }}>
            <strong style={{ color: "var(--ink)" }}>Add your resume for sharper matches.</strong> We’ll fill in your skills and experience
            for you.
          </p>
          <ChooseResumeButton onFile={onFile} minHeight={44} padding="0 18px" />
        </div>
      )}
    </section>
  );
}
