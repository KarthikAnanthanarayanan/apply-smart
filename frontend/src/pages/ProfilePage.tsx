import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { BusyButton } from "../components/BusyButton";
import { BinIcon, EditIcon, UploadIcon } from "../components/Icons";
import type { Draft, ProjectDraft, RoleDraft } from "../features/profile/draft";
import { EducationField, LevelField, RolesField } from "../features/profile/fields";
import { RESUME_ACCEPT } from "../features/upload/resumeFile";
import { stillMotion } from "../lib/motion";

interface Props {
  draft: Draft;
  setDraft: (patch: Partial<Draft>) => void;
  name: string;
  initials: string;
  email: string;
  resumeName: string | null; // the resume's file name, once one has been read
  barShown: boolean; // the review or save bar is up, so the page leaves room for it
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  deleting: boolean;
  onDelete: () => void;
  onSignOut: () => void;
}

function focusSoon(id: string) {
  setTimeout(() => document.getElementById(id)?.focus(), 20);
}

function Experience({ draft, setDraft }: { draft: Draft; setDraft: Props["setDraft"] }) {
  const [editing, setEditing] = useState<number | null>(null);
  const roles = draft.experience;
  const change = (i: number, patch: Partial<RoleDraft>) =>
    setDraft({ experience: roles.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const remove = (i: number) => {
    setDraft({ experience: roles.filter((_, j) => j !== i) });
    setEditing(null);
  };
  return (
    <section className="pcard">
      <h2>Experience</h2>
      <ol className="items">
        {roles.length === 0 && <li className="muted">Nothing added yet.</li>}
        {roles.map((role, i) =>
          editing === i ? (
            <li key={i} className="item">
              <div className="where">
                <label className="sr" htmlFor={`e${i}t`}>
                  Job title
                </label>
                <input
                  className="input"
                  id={`e${i}t`}
                  placeholder="Job title"
                  value={role.title}
                  onChange={(e) => change(i, { title: e.target.value })}
                />
                <label className="sr" htmlFor={`e${i}c`}>
                  Company
                </label>
                <input
                  className="input"
                  id={`e${i}c`}
                  placeholder="Company"
                  value={role.company}
                  onChange={(e) => change(i, { company: e.target.value })}
                />
                <label className="sr" htmlFor={`e${i}d`}>
                  Dates
                </label>
                <input
                  className="select"
                  id={`e${i}d`}
                  placeholder="e.g. Feb 2024 – present"
                  value={role.dates}
                  onChange={(e) => change(i, { dates: e.target.value })}
                />
              </div>
              <label className="sr" htmlFor={`e${i}p`}>
                What you did, one per line
              </label>
              <textarea
                className="input area"
                id={`e${i}p`}
                rows={4}
                placeholder="What you did, one per line"
                value={role.points.join("\n")}
                onChange={(e) => change(i, { points: e.target.value.split("\n") })}
              />
              <div className="row-end">
                <button type="button" className="ibtn" onClick={() => remove(i)}>
                  <BinIcon />
                  Remove
                </button>
                <button type="button" className="choose sm" onClick={() => setEditing(null)}>
                  Done
                </button>
              </div>
            </li>
          ) : (
            <li key={i} className="item">
              <div className="row">
                <div>
                  <strong>{role.title || "Untitled role"}</strong> <span className="muted">· {role.company || "Company"}</span>
                  <div className="muted small">{role.dates}</div>
                </div>
                <div className="row-btns">
                  <button type="button" className="ibtn" aria-label={`Edit ${role.title || "role"}`} onClick={() => setEditing(i)}>
                    <EditIcon />
                  </button>
                  <button type="button" className="ibtn" aria-label={`Remove ${role.title || "role"}`} onClick={() => remove(i)}>
                    <BinIcon />
                  </button>
                </div>
              </div>
              <ul>
                {role.points
                  .filter((point) => point.trim())
                  .map((point, j) => (
                    <li key={j}>{point}</li>
                  ))}
              </ul>
            </li>
          ),
        )}
      </ol>
      <div>
        <button
          type="button"
          className="addlink"
          aria-label="Add experience"
          onClick={() => {
            setDraft({ experience: [...roles, { title: "", company: "", dates: "", points: [] }] });
            setEditing(roles.length);
            focusSoon(`e${roles.length}t`);
          }}
        >
          + Add
        </button>
      </div>
    </section>
  );
}

function Projects({ draft, setDraft }: { draft: Draft; setDraft: Props["setDraft"] }) {
  const [editing, setEditing] = useState<number | null>(null);
  const projects = draft.projects;
  const change = (i: number, patch: Partial<ProjectDraft>) =>
    setDraft({ projects: projects.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const remove = (i: number) => {
    setDraft({ projects: projects.filter((_, j) => j !== i) });
    setEditing(null);
  };
  return (
    <section className="pcard">
      <h2>Projects</h2>
      <ol className="items">
        {projects.length === 0 && <li className="muted">Nothing added yet.</li>}
        {projects.map((project, i) =>
          editing === i ? (
            <li key={i} className="item">
              <label className="sr" htmlFor={`p${i}`}>
                Describe the project
              </label>
              <textarea
                className="input area"
                id={`p${i}`}
                rows={3}
                placeholder="Describe the project"
                value={project.desc}
                onChange={(e) => change(i, { desc: e.target.value })}
              />
              <div className="row-end">
                <button type="button" className="ibtn" onClick={() => remove(i)}>
                  <BinIcon />
                  Remove
                </button>
                <button type="button" className="choose sm" onClick={() => setEditing(null)}>
                  Done
                </button>
              </div>
            </li>
          ) : (
            <li key={i} className="item">
              <div className="row">
                <p style={{ margin: 0, flex: "1 1 auto", minWidth: 0, lineHeight: 1.55, fontWeight: 500 }}>
                  {project.desc || "Empty project"}
                </p>
                <div className="row-btns">
                  <button type="button" className="ibtn" aria-label={`Edit project ${i + 1}`} onClick={() => setEditing(i)}>
                    <EditIcon />
                  </button>
                  <button type="button" className="ibtn" aria-label={`Remove project ${i + 1}`} onClick={() => remove(i)}>
                    <BinIcon />
                  </button>
                </div>
              </div>
            </li>
          ),
        )}
      </ol>
      <div>
        <button
          type="button"
          className="addlink"
          aria-label="Add project"
          onClick={() => {
            setDraft({ projects: [...projects, { name: "", desc: "", tools: [] }] });
            setEditing(projects.length);
            focusSoon(`p${projects.length}`);
          }}
        >
          + Add
        </button>
      </div>
    </section>
  );
}

function Account({ email, deleting, onDelete, onSignOut }: Pick<Props, "email" | "deleting" | "onDelete" | "onSignOut">) {
  const [confirming, setConfirming] = useState(false);
  const [closing, setClosing] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  const ask = useRef<HTMLButtonElement>(null);
  const backed = useRef(false); // Keep my account was pressed: focus returns to the delete button

  useEffect(() => {
    if (confirming) keep.current?.focus();
    else if (backed.current) {
      backed.current = false;
      ask.current?.focus();
    }
  }, [confirming]);

  const cancel = () => {
    const done = () => {
      backed.current = true;
      setConfirming(false);
      setClosing(false);
    };
    if (stillMotion()) {
      done();
      return;
    }
    setClosing(true);
    setTimeout(done, 160);
  };

  return (
    <section className="pcard">
      <h2>Account</h2>
      <p style={{ margin: 0 }}>
        Signed in as <strong>{email}</strong>
      </p>
      {confirming ? (
        <div className={`confirm${closing ? " closing" : ""}`} role="alertdialog" aria-labelledby="del-t">
          <p id="del-t" style={{ margin: 0, fontWeight: 700 }}>
            Delete your account?
          </p>
          <p style={{ margin: 0, color: "var(--slate)" }}>
            This deletes your resume, profile and job history, and takes you back to the start.
          </p>
          <div className="row-btns">
            <button type="button" className="ghost" ref={keep} onClick={cancel}>
              Keep my account
            </button>
            <BusyButton className="choose sm" style={{ background: "var(--danger)" }} busy={deleting} onClick={onDelete}>
              Delete and start over
            </BusyButton>
          </div>
        </div>
      ) : (
        <div className="row-btns" style={{ flexWrap: "wrap", gap: 12, alignItems: "center" }}>
          <button type="button" className="danger" ref={ask} onClick={() => setConfirming(true)}>
            Delete my account and start over
          </button>
          <button type="button" className="textbtn" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      )}
    </section>
  );
}

export function ProfilePage(props: Props) {
  const { draft, setDraft, name, initials, resumeName, onFile } = props;
  return (
    <section className="profile" aria-labelledby="pr-h">
      <div className="card phead" style={{ marginTop: -28 }}>
        <span className="pinit" aria-hidden="true">
          {initials}
        </span>
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <h1 id="pr-h" className="title" style={{ fontSize: "clamp(26px,3.4vw,34px)" }}>
            {name || "Your profile"}
          </h1>
        </div>
      </div>

      <section className="pcard">
        <h2>Your resume</h2>
        {resumeName ? (
          <div className="file">
            <span className="badge" aria-hidden="true">
              {/\.docx?$/i.test(resumeName) ? "DOC" : "PDF"}
            </span>
            <div style={{ flex: "1 1 200px", minWidth: 0 }}>
              <strong style={{ overflowWrap: "anywhere" }}>{resumeName}</strong>
            </div>
            <label className="ghost">
              <UploadIcon />
              Replace
              <input type="file" className="sr" accept={RESUME_ACCEPT} onChange={onFile} />
            </label>
          </div>
        ) : (
          <div className="file" style={{ background: "var(--tint)", borderColor: "var(--tint)" }}>
            <p style={{ margin: 0, flex: "1 1 260px" }}>
              <strong>Add your resume for sharper matches.</strong> We’ll fill in your experience for you.
            </p>
            <label className="choose sm">
              <UploadIcon />
              Choose your resume
              <input type="file" className="sr" accept={RESUME_ACCEPT} onChange={onFile} />
            </label>
          </div>
        )}
      </section>
      <section className="pcard">
        <h2>What you’re looking for</h2>
        <RolesField id="p-role" draft={draft} setDraft={setDraft} placeholder="Add a role, then Enter" />
        <LevelField draft={draft} setDraft={setDraft} />
      </section>
      <section className="pcard">
        <h2>Education</h2>
        <EducationField prefix="p" draft={draft} setDraft={setDraft} label={false} />
      </section>
      <Experience draft={draft} setDraft={setDraft} />
      <Projects draft={draft} setDraft={setDraft} />
      <Account email={props.email} deleting={props.deleting} onDelete={props.onDelete} onSignOut={props.onSignOut} />
      <div style={{ height: props.barShown ? 90 : 20 }} />
    </section>
  );
}
