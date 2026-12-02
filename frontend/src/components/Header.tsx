import type { KeyboardEvent } from "react";
import { HowItWorksDrawer } from "./HowItWorksDrawer";
import { Logo } from "./icons/Logo";
import { SearchIcon } from "./icons/SearchIcon";
import { Sparkles } from "./icons/Sparkles";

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

export function Header(props: Props) {
  const { view, engineOpen } = props;
  const feed = view === "feed";
  return (
    <header
      className="lp-header"
      style={{ background: props.solid ? "var(--surface)" : "transparent", borderBottomColor: props.solid ? "var(--line)" : "transparent" }}
    >
      <div
        className="lp-top"
        style={{
          maxWidth: 1100,
          margin: "0 auto",
          padding: "14px 20px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px 16px",
        }}
      >
        <div className="lp-top-l" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px 16px" }}>
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              props.goFeed();
            }}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              color: "var(--ink)",
              textDecoration: "none",
              borderRadius: "var(--r-sm)",
            }}
          >
            <Logo />
            <span
              className="lp-brand"
              style={{ fontFamily: "Figtree, Inter, system-ui, sans-serif", fontWeight: 800, fontSize: 18, letterSpacing: "-0.02em" }}
            >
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
            <input
              id="lp-qd"
              type="search"
              placeholder="Ask for a role…"
              value={props.query}
              onChange={(e) => props.onQuery(e.target.value)}
              onKeyDown={props.onSearchKey}
            />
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
            <button
              type="button"
              className="lp-hiw"
              aria-label="How it works"
              aria-expanded={engineOpen}
              aria-controls="lp-engine"
              onClick={props.toggleEngine}
            >
              <Sparkles size={18} className="lp-hiw-spark" animated />
              <span className="lp-hiw-text">How it works</span>
            </button>
          </nav>
          {props.isReady ? (
            <button
              type="button"
              className="lp-avatar"
              aria-label="Your profile"
              aria-current={view === "profile" ? "page" : "false"}
              onClick={props.goProfile}
            >
              <span
                aria-hidden="true"
                className="lp-avatar-dot"
                style={{ boxShadow: view === "profile" ? "0 0 0 2px var(--surface), 0 0 0 4px var(--brand)" : "none" }}
              >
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
      <HowItWorksDrawer
        open={engineOpen}
        jobsRead={props.jobsRead}
        employers={props.employers}
        standardTitles={props.standardTitles}
        scoredN={props.scoredN}
        scoredLabel={props.scoredLabel}
      />
    </header>
  );
}
