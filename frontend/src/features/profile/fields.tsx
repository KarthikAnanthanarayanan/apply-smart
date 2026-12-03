import { useState } from "react";
import { CrossIcon } from "../../components/Icons";
import { LEVEL_CHOICES, withRole, type Draft } from "./draft";

type SetDraft = (patch: Partial<Draft>) => void;

export function RolesField({ id, draft, setDraft, placeholder }: { id: string; draft: Draft; setDraft: SetDraft; placeholder: string }) {
  const [text, setText] = useState("");
  const add = () => {
    if (!text.trim()) return;
    setDraft({ roles: withRole(draft.roles, text) });
    setText("");
  };
  return (
    <div className="field">
      <label className="h3" htmlFor={id}>
        Roles
      </label>
      <div className="chipbox">
        {draft.roles.map((role) => (
          <span key={role} className="tag">
            {role}
            <button type="button" aria-label={`Remove ${role}`} onClick={() => setDraft({ roles: draft.roles.filter((r) => r !== role) })}>
              <CrossIcon />
            </button>
          </span>
        ))}
        <input
          id={id}
          value={text}
          placeholder={draft.roles.length ? "Add another, then Enter" : placeholder}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            } else if (e.key === "Backspace" && !text && draft.roles.length) {
              setDraft({ roles: draft.roles.slice(0, -1) });
            }
          }}
        />
      </div>
    </div>
  );
}

export function LevelField({ draft, setDraft }: { draft: Draft; setDraft: SetDraft }) {
  return (
    <div className="field" role="radiogroup" aria-label="Level">
      <span className="h3" aria-hidden="true">
        Level
      </span>
      <div className="lvl">
        {LEVEL_CHOICES.map(({ label, level }) => (
          <button
            key={level}
            type="button"
            role="radio"
            className="seg"
            aria-checked={draft.level === level}
            onClick={() => setDraft({ level })}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function EducationField({ prefix, draft, setDraft, label }: { prefix: string; draft: Draft; setDraft: SetDraft; label: boolean }) {
  return (
    <div className="field" role="group" aria-label="Education">
      {label && (
        <span className="h3" aria-hidden="true">
          Education
        </span>
      )}
      <div className="where">
        <label className="sr" htmlFor={`${prefix}-inst`}>
          Institution
        </label>
        <input
          className="input"
          id={`${prefix}-inst`}
          placeholder="Institution"
          value={draft.institution}
          onChange={(e) => setDraft({ institution: e.target.value })}
        />
        <label className="sr" htmlFor={`${prefix}-deg`}>
          Degree
        </label>
        <input
          className="input"
          id={`${prefix}-deg`}
          placeholder="Degree"
          value={draft.degree}
          onChange={(e) => setDraft({ degree: e.target.value })}
        />
        <label className="sr" htmlFor={`${prefix}-yr`}>
          Graduation year
        </label>
        <input
          className="select"
          id={`${prefix}-yr`}
          inputMode="numeric"
          maxLength={4}
          placeholder="Graduation year"
          value={draft.gradYear}
          onChange={(e) => setDraft({ gradYear: e.target.value.replace(/\D/g, "").slice(0, 4) })}
        />
      </div>
    </div>
  );
}
