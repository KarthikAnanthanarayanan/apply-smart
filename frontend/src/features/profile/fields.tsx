import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CrossIcon } from "../../components/Icons";
import { completedBy, graduationText, LEVEL_CHOICES, withRole, type Draft } from "./draft";

type SetDraft = (patch: Partial<Draft>) => void;
const CLOSE_AFTER_BLUR_MS = 120;

interface RolesProps {
  id: string;
  draft: Draft;
  setDraft: SetDraft;
  placeholder: string;
  onProfile?: boolean; // the profile's Roles section: chips and "+ Add", the input only while adding
}

// The roles someone wants, as removable chips. Enter adds what's typed, as does leaving the field; Backspace in an
// empty field removes the last chip. On the profile the input opens from "+ Add" and closes on Escape or when left empty.
export function RolesField({ id, draft, setDraft, placeholder, onProfile = false }: RolesProps) {
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const showInput = !onProfile || adding || draft.roles.length === 0;

  const add = () => {
    if (!text.trim()) return;
    setDraft({ roles: withRole(draft.roles, text) });
    setText("");
  };

  const remove = (role: string, at: number) => {
    flushSync(() => setDraft({ roles: draft.roles.filter((r) => r !== role) }));
    const buttons = root.current?.querySelectorAll<HTMLElement>(".tag button");
    (buttons?.[at] ?? buttons?.[at - 1] ?? addButton.current ?? input.current)?.focus();
  };

  const startAdding = () => {
    flushSync(() => setAdding(true));
    input.current?.focus();
  };

  const stopAdding = () => {
    flushSync(() => setAdding(false));
    addButton.current?.focus();
  };

  return (
    <div className="field" ref={root}>
      {showInput && (
        <label className={onProfile ? "sr" : "h3"} htmlFor={id}>
          Roles
        </label>
      )}
      <div className="chipbox">
        {draft.roles.map((role, i) => (
          <span key={role} className="tag">
            {role}
            <button type="button" aria-label={`Remove ${role}`} onClick={() => remove(role, i)}>
              <CrossIcon />
            </button>
          </span>
        ))}
        {showInput ? (
          <input
            ref={input}
            id={id}
            value={text}
            placeholder={onProfile ? "Role title" : draft.roles.length ? "+ Add a role" : placeholder}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              add();
              if (onProfile) setTimeout(() => document.activeElement !== input.current && setAdding(false), CLOSE_AFTER_BLUR_MS);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              } else if (e.key === "Escape" && onProfile && adding) {
                e.preventDefault();
                setText("");
                stopAdding();
              } else if (e.key === "Backspace" && !text && draft.roles.length) {
                setDraft({ roles: draft.roles.slice(0, -1) });
              }
            }}
          />
        ) : (
          <button type="button" className="addlink" aria-label="Add a role" ref={addButton} onClick={startAdding}>
            + Add
          </button>
        )}
      </div>
    </div>
  );
}

const LEVEL_KEYS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

// One Tab stop: the arrow keys move the choice along, as in any radio group.
export function LevelField({ draft, setDraft }: { draft: Draft; setDraft: SetDraft }) {
  const group = useRef<HTMLDivElement>(null);
  const at = LEVEL_CHOICES.findIndex((choice) => choice.level === draft.level);
  return (
    <div className="field" role="radiogroup" aria-label="Level">
      <span className="h3" aria-hidden="true">
        Level
      </span>
      <div
        className="lvl"
        ref={group}
        onKeyDown={(e) => {
          const step = LEVEL_KEYS[e.key];
          if (!step) return;
          e.preventDefault();
          const next = (Math.max(at, 0) + step + LEVEL_CHOICES.length) % LEVEL_CHOICES.length;
          setDraft({ level: LEVEL_CHOICES[next]!.level });
          group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
        }}
      >
        {LEVEL_CHOICES.map(({ label, level }, i) => (
          <button
            key={level}
            type="button"
            role="radio"
            className="seg"
            aria-checked={draft.level === level}
            tabIndex={i === Math.max(at, 0) ? 0 : -1}
            onClick={() => setDraft({ level })}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

// Institution, degree and graduation year, each with its label above it; a year still to come reads "Expected 2027".
export function EducationField({ prefix, draft, setDraft, label }: { prefix: string; draft: Draft; setDraft: SetDraft; label: boolean }) {
  return (
    <div className="field" role="group" aria-label="Education">
      {label && (
        <span className="h3" aria-hidden="true">
          Education
        </span>
      )}
      <div className="where">
        <div className="fl">
          <label htmlFor={`${prefix}-inst`}>Institution</label>
          <input
            className="input"
            id={`${prefix}-inst`}
            placeholder="Institution"
            value={draft.institution}
            onChange={(e) => setDraft({ institution: e.target.value })}
          />
        </div>
        <div className="fl">
          <label htmlFor={`${prefix}-deg`}>Degree</label>
          <input
            className="input"
            id={`${prefix}-deg`}
            placeholder="Degree"
            value={draft.degree}
            onChange={(e) => setDraft({ degree: e.target.value })}
          />
        </div>
        <div className="fl fl-yr">
          <label htmlFor={`${prefix}-yr`}>Graduation year</label>
          <input
            className="select"
            id={`${prefix}-yr`}
            inputMode="numeric"
            maxLength={4}
            placeholder="Graduation year"
            value={draft.gradYear}
            aria-describedby={!draft.completed && draft.gradYear ? `${prefix}-yr-note` : undefined}
            onChange={(e) => {
              const gradYear = e.target.value.replace(/\D/g, "").slice(0, 4);
              setDraft({ gradYear, completed: completedBy(gradYear) });
            }}
          />
          {!draft.completed && draft.gradYear && (
            <span className="muted small" id={`${prefix}-yr-note`}>
              {graduationText(draft.gradYear, false)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
