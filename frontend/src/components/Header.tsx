import type { KeyboardEvent } from "react";
import { Logo, SearchIcon, Sparkles } from "./Icons";

interface Props {
  solid: boolean;
  docked: boolean;
  view: "feed" | "profile";
  isReady: boolean;
  initials: string;
  query: string;
  onQuery: (value: string) => void;
  onSearchKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  goFeed: () => void;
  goProfile: () => void;
  goCreate: () => void;
  engineOpen: boolean;
  toggleEngine: () => void;
  jobsRead: string;
  employers: string;
  standardTitles: string;
  scoredN: string;
  scoredLabel: string;
}

const STEPS = [
  ["01", "Read", "Every open job pulled straight from employers’ own boards"],
  ["02", "Understood", null],
  ["03", "Shortlisted", "Once you add your resume, the roles closest to you"],
  ["04", "Scored", "Each one read against your resume, with reasons and checks"],
] as const;

const statBox = {
  flex: "1 1 160px",
  minWidth: 0,
  background: "var(--surface)",
  border: "1px solid var(--line)",
  borderRadius: "var(--r-md)",
  padding: "14px 16px",
  display: "flex",
  flexDirection: "column",
  gap: 4,
  textAlign: "left",
} as const;

export function Header(props: Props) {
  const { view, engineOpen } = props;
  const feed = view === "feed";
  return (
    <header className="lp-header" style={{ background: props.solid ? "var(--surface)" : "transparent", borderBottomColor: props.solid ? "var(--line)" : "transparent" }}>
      <div className="lp-top" style={{ maxWidth: 1100, margin: "0 auto", padding: "14px 20px", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "12px 16px" }}>
        <div className="lp-top-l" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px 16px" }}>
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              props.goFeed();
            }}
            style={{ display: "flex", alignItems: "center", gap: 10, color: "var(--ink)", textDecoration: "none", borderRadius: "var(--r-sm)" }}
          >
            <Logo />
            <span className="lp-brand" style={{ fontFamily: "Figtree, Inter, system-ui, sans-serif", fontWeight: 800, fontSize: 18, letterSpacing: "-0.02em" }}>
              Apply Smart
            </span>
          </a>
        </div>
        {props.docked && (
          <div className="lp-dock lp-search" role="search">
            <SearchIcon />
            <label htmlFor="lp-qd" className="lp-sr">
              Describe the jobs you want, in plain words
            </label>
            <input id="lp-qd" type="search" placeholder="Ask for a role…" value={props.query} onChange={(e) => props.onQuery(e.target.value)} onKeyDown={props.onSearchKey} />
          </div>
        )}
        <div className="lp-navr" style={{ display: "flex", alignItems: "center", gap: 28 }}>
          <nav aria-label="Main" className="lp-links" style={{ display: "flex", alignItems: "center", gap: 28 }}>
            <button
              type="button"
              className="lp-link"
              aria-current={feed ? "page" : "false"}
              onClick={props.goFeed}
              style={{ color: feed ? "var(--ink)" : "var(--slate)", borderBottomColor: feed ? "var(--brand)" : "transparent" }}
            >
              Jobs
            </button>
            <button type="button" className="lp-hiw" aria-label="How it works" aria-expanded={engineOpen} aria-controls="lp-engine" onClick={props.toggleEngine}>
              <Sparkles size={18} className="lp-hiw-spark" animated />
              <span className="lp-hiw-text">How it works</span>
            </button>
          </nav>
          {props.isReady ? (
            <button type="button" className="lp-avatar" aria-label="Your profile" aria-current={view === "profile" ? "page" : "false"} onClick={props.goProfile}>
              <span aria-hidden="true" className="lp-avatar-dot" style={{ boxShadow: view === "profile" ? "0 0 0 2px var(--surface), 0 0 0 4px var(--brand)" : "none" }}>
                {props.initials}
              </span>
            </button>
          ) : (
            <button type="button" className="lp-cta" onClick={props.goCreate}>
              Add your resume
            </button>
          )}
        </div>
      </div>
      <div
        id="lp-engine"
        className="lp-drawer"
        aria-hidden={!engineOpen}
        inert={!engineOpen}
        style={{
          background: "var(--surface)",
          borderTop: "1px solid var(--line)",
          maxHeight: engineOpen ? 900 : 0,
          opacity: engineOpen ? 1 : 0,
          transform: engineOpen ? "translateY(0)" : "translateY(-8px)",
          overflow: "hidden",
        }}
      >
        <ol style={{ margin: "0 auto", padding: "16px 20px 20px", maxWidth: 1100, boxSizing: "border-box", listStyle: "none", display: "flex", flexWrap: "wrap", gap: 10 }}>
          <li style={{ flex: "1 1 100%", display: "flex", flexWrap: "wrap", gap: 10, padding: 0, background: "none", border: 0 }}>
            {[
              [props.jobsRead, "jobs read overnight"],
              [props.employers, "employer job boards"],
              [props.scoredN, props.scoredLabel],
            ].map(([figure, label]) => (
              <div key={label} style={statBox}>
                <span style={{ font: "600 24px Inter, system-ui, sans-serif", letterSpacing: "-0.02em", color: "var(--navy)" }}>{figure}</span>
                <span style={{ fontSize: 13, color: "var(--slate)" }}>{label}</span>
              </div>
            ))}
          </li>
          {STEPS.map(([num, title, text]) => (
            <li
              key={num}
              style={{ flex: "1 1 200px", minWidth: 0, display: "flex", flexDirection: "column", gap: 6, textAlign: "left", background: "var(--surface)", border: "1px solid var(--line)", borderRadius: "var(--r-md)", padding: "14px 16px" }}
            >
              <span style={{ font: "600 13px Inter, system-ui, sans-serif", color: "var(--brand)" }}>{num}</span>
              <span style={{ fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>{title}</span>
              <span style={{ fontSize: 13, lineHeight: 1.45, color: "var(--slate)" }}>{text ?? `Each job title mapped to one of ${props.standardTitles} standard roles`}</span>
            </li>
          ))}
        </ol>
      </div>
    </header>
  );
}
