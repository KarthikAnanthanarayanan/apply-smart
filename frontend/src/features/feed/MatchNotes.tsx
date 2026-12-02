import type { Match } from "../../api/matches";

export function MatchNotes({ match }: { match: Match }) {
  return (
    <div className="lp-notes lp-reveal">
      {match.reasons.length > 0 && (
        <section className="lp-fit">
          <h4>
            <span aria-hidden="true" style={{ background: "var(--navy)" }} />
            Why you’d fit
          </h4>
          {match.reasons.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </section>
      )}
      {match.checks.length > 0 && (
        <section className="lp-chk">
          <h4>
            <span aria-hidden="true" style={{ background: "var(--amber)" }} />
            Before you apply
          </h4>
          {match.checks.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </section>
      )}
    </div>
  );
}
