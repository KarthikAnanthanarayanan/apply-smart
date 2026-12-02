import type { ChangeEvent } from "react";
import { UploadIcon } from "../../components/icons/UploadIcon";
import { RESUME_ACCEPT } from "./resumeFile";

interface Props {
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  minHeight?: number;
  padding?: string;
  autoFocus?: boolean;
}

export function ChooseResumeButton({ onFile, minHeight = 52, padding = "0 26px", autoFocus = false }: Props) {
  return (
    <label className="lp-choose" style={{ minHeight, padding, fontSize: 15, background: "var(--brand)" }}>
      <UploadIcon />
      Choose your resume
      <input type="file" accept={RESUME_ACCEPT} className="lp-file" data-autofocus={autoFocus || undefined} onChange={onFile} />
    </label>
  );
}
