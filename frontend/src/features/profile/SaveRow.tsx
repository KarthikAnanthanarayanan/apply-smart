import { Tick } from "../../components/icons/Tick";

export function SaveRow({ dirty, discard, save }: { dirty: boolean; discard: () => void; save: () => void }) {
  return (
    <div className="lp-saverow" role="region" aria-label="Save your profile">
      {dirty ? (
        <>
          <span style={{ flex: "1 1 auto", fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>You have unsaved changes</span>
          <button type="button" className="lp-ghost" onClick={discard}>
            Discard
          </button>
          <button
            type="button"
            className="lp-choose"
            onClick={save}
            style={{ minHeight: 48, padding: "0 22px", fontSize: 15, border: 0, background: "var(--brand)" }}
          >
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
  );
}
