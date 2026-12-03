import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { BusyButton } from "../components/BusyButton";
import { UploadIcon } from "../components/Icons";
import type { Draft } from "../features/profile/draft";
import { EducationField, LevelField, RolesField } from "../features/profile/fields";
import { RESUME_ACCEPT } from "../features/upload/resumeFile";
import { stillMotion } from "../lib/motion";

interface Props {
  draft: Draft;
  setDraft: (patch: Partial<Draft>) => void;
  error: string;
  creating: boolean;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onCreate: () => void; // Create my profile from the basics
}

export function AddProfilePage({ draft, setDraft, error, creating, onFile, onCreate }: Props) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const basics = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open || closing) return;
    const timer = setTimeout(() => {
      document.getElementById("b-role")?.focus({ preventScroll: true });
      basics.current?.scrollIntoView({ behavior: stillMotion() ? "auto" : "smooth", block: "start" });
    }, 30);
    return () => clearTimeout(timer);
  }, [open, closing]);

  const toggle = () => {
    if (!open) {
      setOpen(true);
      return;
    }
    if (stillMotion()) {
      setOpen(false);
      return;
    }
    setClosing(true);
    setTimeout(() => {
      setOpen(false);
      setClosing(false);
    }, 160);
  };

  return (
    <section className="profile" aria-labelledby="ap-h">
      <div className="card" style={{ marginTop: -28 }}>
        <div className="welcome">
          <h1 id="ap-h" className="title">
            Your dream job is one upload away
          </h1>
          <p className="lede">
            Add your resume and we’ll do the searching for <u>you</u>.
          </p>
          <label className="choose upl" style={{ marginTop: 4 }}>
            <UploadIcon />
            Choose your resume
            <input type="file" className="sr" accept={RESUME_ACCEPT} onChange={onFile} />
          </label>
          <button type="button" className="textbtn" aria-expanded={open} aria-controls="basics" onClick={toggle}>
            {open ? "Hide the basics" : "No resume handy? Fill in the basics"}
          </button>
        </div>
        <div className="proof">
          <strong>78%</strong>
          <span>
            of users landed their first interview
            <br />
            with AI-powered matching
          </span>
        </div>
      </div>
      {open && (
        <section ref={basics} className={`pcard basics${closing ? " closing" : ""}`} id="basics" aria-label="The basics">
          <RolesField id="b-role" draft={draft} setDraft={setDraft} placeholder="e.g. Software Engineer, then Enter" />
          <LevelField draft={draft} setDraft={setDraft} />
          <EducationField prefix="b" draft={draft} setDraft={setDraft} label />
          <div className="saverow" style={{ border: 0, padding: 0 }}>
            {error && (
              <p role="alert" className="err">
                {error}
              </p>
            )}
            <BusyButton className="choose" busy={creating} onClick={onCreate}>
              Create my profile
            </BusyButton>
          </div>
        </section>
      )}
    </section>
  );
}
