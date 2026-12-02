import type { ChangeEvent, DragEvent, KeyboardEvent, RefObject } from "react";
import { LEVELS, type Level, type ResumeProfile } from "../lib/api";
import { datesText, levelLabel, RESUME_ACCEPT, STATES } from "../lib/format";
import { Cross, Tick, UploadIcon } from "./Icons";

interface DropProps {
  dragOver: boolean;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent) => void;
}

export function ChooseResume({ onFile, minHeight = 52, padding = "0 26px" }: { onFile: (event: ChangeEvent<HTMLInputElement>) => void; minHeight?: number; padding?: string }) {
  return (
    <label className="lp-choose" style={{ minHeight, padding, fontSize: 15, background: "var(--brand)" }}>
      <UploadIcon />
      Choose your resume
      <input type="file" accept={RESUME_ACCEPT} className="lp-file" onChange={onFile} />
    </label>
  );
}

export function ProfileVisitor({ onFile, drop }: { onFile: (event: ChangeEvent<HTMLInputElement>) => void; drop: DropProps }) {
  return (
    <>
      <section aria-labelledby="pv-h" style={{ position: "relative", zIndex: 2, maxWidth: 760, margin: "0 auto", padding: "0 20px" }}>
        <div className="lp-card" onDragOver={drop.onDragOver} onDragLeave={drop.onDragLeave} onDrop={drop.onDrop} style={{ borderColor: drop.dragOver ? "var(--brand)" : "var(--line)" }}>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14, textAlign: "center" }}>
            <h1 id="pv-h" className="lp-title">
              All we need is your resume.
            </h1>
            <div style={{ marginTop: 8, display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
              <ChooseResume onFile={onFile} />
            </div>
          </div>
        </div>
      </section>
      <div style={{ height: 120 }} />
    </>
  );
}

export interface Draft {
  roles: string[];
  newRole: string;
  level: Level;
  state: string;
  city: string;
}

interface ReadyProps {
  draft: Draft;
  setDraft: (patch: Partial<Draft>) => void;
  resume: ResumeProfile | null;
  resumeName: string | null;
  justRead: boolean;
  displayName: string;
  initials: string;
  email: string;
  reviewing: boolean;
  dirty: boolean;
  formError: string;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  discard: () => void;
  save: () => void;
  confirmingDelete: boolean;
  askDelete: () => void;
  cancelDelete: () => void;
  doDelete: () => void;
  deleting: boolean;
  signOut: () => void;
  cancelDeleteRef: RefObject<HTMLButtonElement | null>;
}

const h2 = { margin: 0, fontFamily: "Figtree, Inter, system-ui, sans-serif", fontWeight: 700, fontSize: 18, letterSpacing: "-0.015em", color: "var(--ink)" } as const;
const sub = { margin: "4px 0 0", fontSize: 15, lineHeight: 1.5, color: "var(--slate)" } as const;
const head = { display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: "10px 16px" } as const;
const MAX_ROLES = 5;

export function ProfileReady(props: ReadyProps) {
  const { draft, setDraft, resume } = props;

  const addRole = () => {
    const role = draft.newRole.trim();
    if (!role) return;
    if (draft.roles.some((r) => r.toLowerCase() === role.toLowerCase()) || draft.roles.length >= MAX_ROLES) {
      setDraft({ newRole: "" });
      return;
    }
    setDraft({ roles: [...draft.roles, role], newRole: "" });
  };
  const onRoleKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addRole();
    } else if (event.key === "Backspace" && !draft.newRole && draft.roles.length) {
      setDraft({ roles: draft.roles.slice(0, -1) });
    }
  };

  return (
    <div style={{ position: "relative", zIndex: 2, maxWidth: 860, margin: "0 auto", padding: "0 20px 140px", display: "flex", flexDirection: "column", gap: 18 }}>
      <section className="lp-card" aria-labelledby="pr-h" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "16px 20px" }}>
        <span
          aria-hidden="true"
          style={{
            flex: "0 0 64px",
            width: 64,
            height: 64,
            borderRadius: "var(--r-lg)",
            background: "var(--brand)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "Figtree, Inter, system-ui, sans-serif",
            fontWeight: 800,
            fontSize: 24,
            color: "var(--surface)",
          }}
        >
          {props.initials}
        </span>
        <div style={{ flex: "1 1 260px", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          <h1 id="pr-h" className="lp-title" style={{ fontSize: "clamp(26px, 3.4vw, 34px)", textAlign: "left" }}>
            {props.displayName}
          </h1>
          <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: "var(--slate)" }}>This is what we match against. Change anything and we’ll rescore your feed.</p>
        </div>
      </section>
      {props.reviewing && (
        <div className="lp-review" role="status">
          <strong>We filled this in from your resume.</strong> Check it over and fix anything we got wrong, then find your matches.
        </div>
      )}
      <section className="lp-pcard">
        <div style={head}>
          <div style={{ minWidth: 0 }}>
            <h2 style={h2}>Your resume</h2>
          </div>
        </div>
        {resume ? (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "14px 16px", padding: "14px 16px", border: "1px solid var(--line)", borderRadius: "var(--r-md)", background: "var(--surface)" }}>
            <span
              aria-hidden="true"
              style={{
                flex: "0 0 44px",
                width: 44,
                height: 52,
                borderRadius: "var(--r-md)",
                background: "var(--surface)",
                border: "1px solid var(--line)",
                display: "flex",
                alignItems: "flex-end",
                justifyContent: "center",
                paddingBottom: 6,
                boxSizing: "border-box",
                font: "700 13px Inter, system-ui, sans-serif",
                color: "var(--slate)",
              }}
            >
              {/\.docx?$/i.test(props.resumeName ?? "") ? "DOC" : "PDF"}
            </span>
            <div style={{ flex: "1 1 200px", minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontWeight: 600, fontSize: 15, color: "var(--ink)", overflowWrap: "anywhere" }}>{props.resumeName ?? "Your resume"}</span>
              <span style={{ fontSize: 13, color: "var(--slate)" }}>{props.justRead ? "Read just now · your profile was filled in from it" : "Your profile was filled in from it"}</span>
            </div>
            <label className="lp-ghost" style={{ cursor: "pointer", position: "relative", gap: 8 }}>
              <UploadIcon />
              Replace
              <input type="file" accept={RESUME_ACCEPT} className="lp-file" onChange={props.onFile} />
            </label>
          </div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "12px 16px", padding: "16px 18px", borderRadius: "var(--r-md)", background: "var(--tint)", border: "1px solid var(--line)" }}>
            <p style={{ margin: 0, flex: "1 1 260px", fontSize: 15, lineHeight: 1.5, color: "var(--ink)" }}>
              <strong style={{ color: "var(--ink)" }}>Add your resume for sharper matches.</strong> We’ll fill in your skills and experience for you.
            </p>
            <ChooseResume onFile={props.onFile} minHeight={44} padding="0 18px" />
          </div>
        )}
      </section>
      <section className="lp-pcard">
        <div style={head}>
          <div style={{ minWidth: 0 }}>
            <h2 style={h2}>What you’re looking for</h2>
            <p style={sub}>Up to 5 roles, your level, and where you are.</p>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <label htmlFor="pr-role" className="lp-h3">
            Roles
          </label>
          <div className="lp-chipbox">
            {draft.roles.map((role) => (
              <span key={role} className="lp-tag">
                {role}
                <button type="button" className="lp-tagx" aria-label={`Remove ${role}`} onClick={() => setDraft({ roles: draft.roles.filter((r) => r !== role) })}>
                  <Cross size={13} strokeWidth={2.6} />
                </button>
              </span>
            ))}
            <input id="pr-role" autoComplete="off" placeholder="Add a role, then Enter" value={draft.newRole} onChange={(e) => setDraft({ newRole: e.target.value })} onKeyDown={onRoleKey} />
          </div>
        </div>
        <div role="radiogroup" aria-label="Level" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span className="lp-h3" aria-hidden="true">
            Level
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, background: "var(--tint)", borderRadius: "var(--r-md)", padding: 4, alignSelf: "flex-start" }}>
            {LEVELS.map((level) => {
              const on = draft.level === level;
              return (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className="lp-seg"
                  onClick={() => setDraft({ level })}
                  style={{
                    background: on ? "var(--surface)" : "transparent",
                    color: on ? "var(--ink)" : "var(--slate)",
                    boxShadow: on ? "0 1px 2px color-mix(in srgb, var(--ink) 12%, transparent)" : "none",
                  }}
                >
                  {levelLabel(level)}
                </button>
              );
            })}
          </div>
        </div>
        <div role="group" aria-label="Where you are" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span className="lp-h3" aria-hidden="true">
            Where
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <label htmlFor="pr-city" className="lp-sr">
              City or suburb
            </label>
            <input id="pr-city" className="lp-input" autoComplete="address-level2" placeholder="City or suburb" value={draft.city} onChange={(e) => setDraft({ city: e.target.value })} style={{ flex: "2 1 200px" }} />
            <label htmlFor="pr-state" className="lp-sr">
              State or territory
            </label>
            <select id="pr-state" className="lp-select" value={draft.state} onChange={(e) => setDraft({ state: e.target.value })} style={{ flex: "1 1 200px" }}>
              <option value="">State or territory</option>
              {STATES.map((state) => (
                <option key={state} value={state}>
                  {state}
                </option>
              ))}
            </select>
          </div>
        </div>
        {props.formError && (
          <p role="alert" style={{ margin: 0, fontSize: 15, fontWeight: 500, color: "var(--navy)" }}>
            {props.formError}
          </p>
        )}
      </section>
      {resume && resume.education.length > 0 && (
        <section className="lp-pcard">
          <div style={head}>
            <div style={{ minWidth: 0 }}>
              <h2 style={h2}>Education</h2>
              <p style={sub}>Used to check rules like “penultimate year only”.</p>
            </div>
          </div>
          <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 12 }}>
            {resume.education.map((entry) => (
              <li key={entry} className="lp-item" style={{ fontSize: 15, fontWeight: 500, lineHeight: 1.5, color: "var(--ink)" }}>
                {entry}
              </li>
            ))}
          </ul>
        </section>
      )}
      {resume && (
        <section className="lp-pcard">
          <div style={head}>
            <h2 style={h2}>Experience</h2>
          </div>
          {resume.experience.length === 0 && <p style={{ margin: 0, fontSize: 15, color: "var(--slate)" }}>Nothing added yet.</p>}
          <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 12 }}>
            {resume.experience.map((role, i) => (
              <li key={`${role.title}-${i}`} className="lp-item">
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: "6px 12px" }}>
                  <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ fontWeight: 700, fontSize: 15, color: "var(--ink)" }}>
                      {role.title || "Untitled role"} <span style={{ fontWeight: 500, color: "var(--slate)" }}>· {role.company || "Company"}</span>
                    </span>
                    <span style={{ font: "500 13px Inter, system-ui, sans-serif", color: "var(--slate)" }}>{datesText(role.start, role.end)}</span>
                  </div>
                </div>
                {role.highlights.length > 0 && (
                  <ul style={{ margin: 0, padding: "0 0 0 18px", display: "flex", flexDirection: "column", gap: 4 }}>
                    {role.highlights.map((point) => (
                      <li key={point} style={{ fontFamily: "Inter, system-ui, sans-serif", fontSize: 15, fontWeight: 500, lineHeight: 1.5, color: "var(--ink)" }}>
                        {point}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {resume && (
        <section className="lp-pcard">
          <div style={head}>
            <h2 style={h2}>Projects</h2>
          </div>
          {resume.projects.length === 0 && <p style={{ margin: 0, fontSize: 15, color: "var(--slate)" }}>Nothing added yet.</p>}
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {resume.projects.map((project, i) => (
              <article key={`${project.name}-${i}`} className="lp-item">
                <p style={{ margin: 0, fontFamily: "Inter, system-ui, sans-serif", fontSize: 15, fontWeight: 500, lineHeight: 1.55, color: "var(--ink)" }}>
                  {project.name && project.description ? `${project.name}: ${project.description}` : project.name || project.description}
                </p>
              </article>
            ))}
          </div>
        </section>
      )}
      {!props.reviewing && (
        <div className="lp-saverow" role="region" aria-label="Save your profile">
          {props.dirty ? (
            <>
              <span style={{ flex: "1 1 auto", fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>You have unsaved changes</span>
              <button type="button" className="lp-ghost" onClick={props.discard}>
                Discard
              </button>
              <button type="button" className="lp-choose" onClick={props.save} style={{ minHeight: 48, padding: "0 22px", fontSize: 15, border: 0, background: "var(--brand)" }}>
                Save and rescore
              </button>
            </>
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 500, color: "var(--navy)" }}>
              <Tick />
              All changes saved. Your feed is up to date.
            </span>
          )}
        </div>
      )}
      <section className="lp-pcard">
        <div style={head}>
          <div style={{ minWidth: 0 }}>
            <h2 style={h2}>Account</h2>
          </div>
        </div>
        <p style={{ margin: 0, fontSize: 15, color: "var(--slate)" }}>
          Signed in as <strong style={{ color: "var(--ink)" }}>{props.email}</strong>
        </p>
        {!props.confirmingDelete ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button type="button" className="lp-danger" onClick={props.askDelete}>
              Delete my account and start over
            </button>
            <button type="button" className="lp-textbtn" onClick={props.signOut}>
              Sign out
            </button>
          </div>
        ) : (
          <div role="alertdialog" aria-labelledby="del-t" aria-describedby="del-d" style={{ border: "1.5px solid var(--danger)", background: "var(--surface)", borderRadius: "var(--r-md)", padding: "16px 18px", display: "flex", flexDirection: "column", gap: 10 }}>
            <p id="del-t" style={{ margin: 0, fontWeight: 700, color: "var(--ink)" }}>
              Delete your account?
            </p>
            <p id="del-d" style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: "var(--ink)" }}>
              This deletes your resume, profile and matches, and takes you back to the start.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button type="button" className="lp-ghost" ref={props.cancelDeleteRef} onClick={props.cancelDelete} disabled={props.deleting}>
                Keep my account
              </button>
              <button type="button" className="lp-choose" onClick={props.doDelete} disabled={props.deleting} style={{ minHeight: 48, padding: "0 20px", border: 0, background: "var(--danger)" }}>
                {props.deleting ? "Deleting…" : "Delete and start over"}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
