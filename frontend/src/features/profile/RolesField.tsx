import type { KeyboardEvent } from "react";
import { Cross } from "../../components/icons/Cross";
import { withRole, type Draft } from "./draft";

interface Props {
  roles: string[];
  newRole: string;
  setDraft: (patch: Partial<Draft>) => void;
}

export function RolesField({ roles, newRole, setDraft }: Props) {
  const addRole = () => {
    const role = newRole.trim();
    if (!role) return;
    setDraft({ roles: withRole(roles, role), newRole: "" });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addRole();
    } else if (event.key === "Backspace" && !newRole && roles.length) {
      setDraft({ roles: roles.slice(0, -1) });
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <label htmlFor="pr-role" className="lp-h3">
        Roles
      </label>
      <div className="lp-chipbox">
        {roles.map((role) => (
          <span key={role} className="lp-tag">
            {role}
            <button
              type="button"
              className="lp-tagx"
              aria-label={`Remove ${role}`}
              onClick={() => setDraft({ roles: roles.filter((r) => r !== role) })}
            >
              <Cross size={13} strokeWidth={2.6} />
            </button>
          </span>
        ))}
        <input
          id="pr-role"
          autoComplete="off"
          placeholder="Add a role, then Enter"
          value={newRole}
          onChange={(e) => setDraft({ newRole: e.target.value })}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}
