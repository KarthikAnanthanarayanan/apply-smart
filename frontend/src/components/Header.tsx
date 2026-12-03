import type { View } from "../lib/router";
import { LogoIcon, StarIcon } from "./Icons";

interface Props {
  view: View;
  hasProfile: boolean; // the Add your profile button becomes the avatar
  initials: string;
  go: (view: View) => void;
}

export function Header({ view, hasProfile, initials, go }: Props) {
  return (
    <header className="hdr">
      <div className="top">
        <a
          href="#jobs"
          className="brand"
          aria-label="Apply Smart, go to Jobs"
          onClick={(e) => {
            e.preventDefault();
            go("jobs");
          }}
        >
          <LogoIcon />
          <span className="brand-name">Apply Smart</span>
        </a>
        <div className="navr">
          <nav className="links" aria-label="Main">
            <button type="button" className="link" aria-current={view === "jobs" ? "page" : "false"} onClick={() => go("jobs")}>
              Jobs
            </button>
            <button
              type="button"
              className="link"
              aria-current={view === "how" ? "page" : "false"}
              aria-label="How it works"
              onClick={() => go("how")}
            >
              <StarIcon />
              <span className="lbl">How it works</span>
            </button>
          </nav>
          {!hasProfile && view !== "profile" && (
            <button type="button" className="cta" onClick={() => go("profile")}>
              Add your profile
            </button>
          )}
          {hasProfile && (
            <button
              type="button"
              className="avatar"
              aria-label="Your profile"
              aria-current={view === "profile" ? "page" : "false"}
              onClick={() => go("profile")}
            >
              <span>{initials}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
