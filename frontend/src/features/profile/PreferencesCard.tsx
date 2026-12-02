import { cardHead, cardSubtitle, cardTitle } from "./cardStyles";
import type { Draft } from "./draft";
import { LevelField } from "./LevelField";
import { RolesField } from "./RolesField";
import { WhereField } from "./WhereField";

export function PreferencesCard({ draft, setDraft, error }: { draft: Draft; setDraft: (patch: Partial<Draft>) => void; error: string }) {
  return (
    <section className="lp-pcard">
      <div style={cardHead}>
        <div style={{ minWidth: 0 }}>
          <h2 style={cardTitle}>What you’re looking for</h2>
          <p style={cardSubtitle}>Up to 5 roles, your level, and where you are.</p>
        </div>
      </div>
      <RolesField roles={draft.roles} newRole={draft.newRole} setDraft={setDraft} />
      <LevelField level={draft.level} onLevel={(level) => setDraft({ level })} />
      <WhereField city={draft.city} state={draft.state} onCity={(city) => setDraft({ city })} onState={(state) => setDraft({ state })} />
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 15, fontWeight: 500, color: "var(--navy)" }}>
          {error}
        </p>
      )}
    </section>
  );
}
