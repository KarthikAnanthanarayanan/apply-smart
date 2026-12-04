import { useState, type ChangeEvent, type ReactNode } from "react";
import { BinIcon, EditIcon, UploadIcon } from "../components/Icons";
import type { Draft, ProjectDraft, RoleDraft } from "../features/profile/draft";
import { EducationField, LevelField, RolesField } from "../features/profile/fields";
import { RESUME_ACCEPT } from "../features/upload/resumeFile";

interface Props {
  draft: Draft;
  setDraft: (patch: Partial<Draft>) => void;
  name: string;
  initials: string;
  hasResume: boolean; // a resume has been read for this account
  resumeName: string | null; // its file name, when this device remembers it
  barShown: boolean; // the review or save bar is up, so the page leaves room for it
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
}

const icon = (children: ReactNode) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
);

const SECTION_ICONS = {
  Resume: icon(
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </>,
  ),
  Roles: icon(
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="12" r=".6" fill="currentColor" />
    </>,
  ),
  Education: icon(
    <>
      <path d="M2 9l10-5 10 5-10 5z" />
      <path d="M6 11v5c3 2 9 2 12 0v-5M22 9v5" />
    </>,
  ),
  Experience: icon(
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18" />
    </>,
  ),
  Projects: icon(<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />),
};

// One section of the profile: its name and icon on the left, its content on the right.
function Section({ title, children }: { title: keyof typeof SECTION_ICONS; children: ReactNode }) {
  return (
    <section className="pcard">
      <h2>
        <span className="sec-ic" aria-hidden="true">
          {SECTION_ICONS[title]}
        </span>
        {title}
      </h2>
      <div className="sec-b">{children}</div>
    </section>
  );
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
    <Section title="Experience">
      <ol className="items tl">
        {roles.length === 0 && <li className="muted">None yet</li>}
        {roles.map((role, i) => {
          const points = role.points.filter((point) => point.trim());
          return editing === i ? (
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
                  <strong>{role.title || "Untitled role"}</strong>{" "}
                  {role.company.trim() && (
                    <span className="muted at">
                      <span className="dot">·&nbsp;</span>
                      {role.company}
                    </span>
                  )}
                  {role.dates.trim() && <div className="muted small">{role.dates}</div>}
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
              {points.length > 0 && (
                <ul>
                  {points.map((point, j) => (
                    <li key={j}>{point}</li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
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
    </Section>
  );
}

const TITLED = /^([^:]{2,60}):\s*(.+)$/s; // "Name: what it does", as a resume's projects are read

// A project's text, its name (the part before the first colon) as its title.
function ProjectText({ desc }: { desc: string }) {
  const titled = TITLED.exec(desc);
  if (!titled) return <span className="pj-d">{desc || "Empty project"}</span>;
  const about = titled[2]!;
  return (
    <>
      <strong className="pj-t">{titled[1]}</strong>
      <span className="pj-d">{about.charAt(0).toUpperCase() + about.slice(1)}</span>
    </>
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
    <Section title="Projects">
      <ol className="items pj">
        {projects.length === 0 && <li className="muted">None yet</li>}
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
                <p className="pj-p">
                  <ProjectText desc={project.desc} />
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
    </Section>
  );
}

function Resume({ hasResume, resumeName, onFile }: Pick<Props, "hasResume" | "resumeName" | "onFile">) {
  if (!hasResume)
    return (
      <div className="file file-empty">
        <p>
          <strong>Add your resume for sharper matches.</strong>
        </p>
        <label className="choose sm">
          <UploadIcon />
          Choose your resume
          <input type="file" className="sr" accept={RESUME_ACCEPT} onChange={onFile} />
        </label>
      </div>
    );
  return (
    <div className="file">
      <span className="badge" aria-hidden="true">
        {resumeName && /\.docx?$/i.test(resumeName) ? "DOC" : "PDF"}
      </span>
      <div>
        <strong style={{ overflowWrap: "anywhere" }}>{resumeName || "Your resume"}</strong>
      </div>
      <label className="ghost">
        <UploadIcon />
        Replace
        <input type="file" className="sr" accept={RESUME_ACCEPT} onChange={onFile} />
      </label>
    </div>
  );
}

export function ProfilePage(props: Props) {
  const { draft, setDraft, name, initials } = props;
  return (
    <section className="profile" aria-labelledby="pr-h">
      <div className="card phead">
        <span className="pinit" aria-hidden="true">
          {initials}
        </span>
        <div>
          <h1 id="pr-h" className="title title-sm">
            {name || "Your profile"}
          </h1>
        </div>
      </div>
      <div className="pgroup">
        <Section title="Resume">
          <Resume hasResume={props.hasResume} resumeName={props.resumeName} onFile={props.onFile} />
        </Section>
        <Section title="Roles">
          <RolesField id="p-role" draft={draft} setDraft={setDraft} placeholder="Role title" onProfile />
          <LevelField draft={draft} setDraft={setDraft} />
        </Section>
        <Section title="Education">
          <EducationField prefix="p" draft={draft} setDraft={setDraft} label={false} />
        </Section>
        <Experience draft={draft} setDraft={setDraft} />
        <Projects draft={draft} setDraft={setDraft} />
      </div>
      <div style={{ height: props.barShown ? 90 : 20 }} />
    </section>
  );
}
