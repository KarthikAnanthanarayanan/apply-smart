import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CrossIcon } from "../../components/Icons";
import { LEVEL_CHOICES, MAX_ROLES, type Draft } from "./draft";

type SetDraft = (patch: Partial<Draft>) => void;

function addRole(text: string, draft: Draft, setDraft: SetDraft, setText: (text: string) => void) {
  const role = text.trim();
  if (!role) return;
  const kept = draft.roles.length >= MAX_ROLES || draft.roles.some((r) => r.toLowerCase() === role.toLowerCase());
  setDraft({ roles: kept ? draft.roles : [...draft.roles, role] });
  setText("");
}

// The roles someone wants, as removable chips. Enter adds what's typed, as does leaving the field; Backspace in an
// empty field removes the last chip. On the profile the input opens from "+ Add" and closes on Escape or when left empty.
export function RolesField({
  id,
  draft,
  setDraft,
  placeholder,
  onProfile = false,
}: {
  id: string;
  draft: Draft;
  setDraft: SetDraft;
  placeholder: string;
  onProfile?: boolean; // the profile's Roles section: chips and "+ Add", the input only while adding
}) {
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const showInput = !onProfile || adding || draft.roles.length === 0;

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
            <button
              type="button"
              aria-label={`Remove ${role}`}
              onClick={() => {
                flushSync(() => setDraft({ roles: draft.roles.filter((r) => r !== role) }));
                const buttons = root.current?.querySelectorAll<HTMLElement>(".tag button");
                (buttons?.[i] ?? buttons?.[i - 1] ?? addButton.current ?? input.current)?.focus();
              }}
            >
              <CrossIcon />
            </button>
          </span>
        ))}
        {showInput ? (
          <input
            ref={input}
            id={id}
            value={text}
            placeholder={onProfile || !draft.roles.length ? placeholder : "+ Add a role"}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              addRole(text, draft, setDraft, setText);
              if (onProfile) setTimeout(() => document.activeElement !== input.current && setAdding(false), 120);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addRole(text, draft, setDraft, setText);
              } else if (e.key === "Escape" && onProfile && adding) {
                e.preventDefault();
                setText("");
                flushSync(() => setAdding(false));
                addButton.current?.focus();
              } else if (e.key === "Backspace" && !text && draft.roles.length) {
                setDraft({ roles: draft.roles.slice(0, -1) });
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="addlink"
            aria-label="Add a role"
            ref={addButton}
            onClick={() => {
              flushSync(() => setAdding(true));
              input.current?.focus();
            }}
          >
            + Add
          </button>
        )}
      </div>
    </div>
  );
}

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
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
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
              // A year later than this one means still studying.
              setDraft({ gradYear, completed: !Number(gradYear) || Number(gradYear) <= new Date().getFullYear() });
            }}
          />
          {!draft.completed && draft.gradYear && (
            <span className="muted small" id={`${prefix}-yr-note`}>
              Expected {draft.gradYear}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
