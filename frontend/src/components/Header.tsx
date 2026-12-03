import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { View } from "../lib/router";
import { LogoIcon, StarIcon } from "./Icons";

interface Props {
  view: View;
  hasProfile: boolean; // the Add your profile button becomes the avatar
  initials: string; // empty without a name
  signedIn: boolean;
  go: (view: View) => void;
  onSignIn: () => void;
}

export function Header({ view, hasProfile, initials, signedIn, go, onSignIn }: Props) {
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
              id="nav-how"
              aria-current={view === "how" ? "page" : "false"}
              aria-label="How it works"
              onClick={() => go("how")}
            >
              <StarIcon />
              <span className="lbl">How it works</span>
            </button>
          </nav>
          {!signedIn && <ProfileMenu onLogIn={onSignIn} onMakeProfile={() => go("profile")} />}
          {signedIn && !hasProfile && view !== "profile" && (
            <button type="button" className="cta" onClick={() => go("profile")}>
              Add your profile
            </button>
          )}
          {hasProfile && (
            <button
              type="button"
              className="avatar"
              aria-label={initials ? `${initials}, your profile` : "Your profile"}
              aria-current={view === "profile" ? "page" : "false"}
              onClick={() => go("profile")}
            >
              <span>{initials || "You"}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

// Add your profile for a signed-out visitor: a menu to log in to an existing account or make a profile.
function ProfileMenu({ onLogIn, onMakeProfile }: { onLogIn: () => void; onMakeProfile: () => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      list[(at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
    } else if (e.key === "Tab") setOpen(false);
  };

  return (
    <div className="pmenu" ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="cta"
        ref={button}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "pmenu-list" : undefined}
        onClick={() => setOpen((was) => !was)}
      >
        Add your profile
        <svg className="caret" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="pmenu-list" id="pmenu-list" role="menu" aria-label="Add your profile">
          <button type="button" role="menuitem" onClick={() => choose(onLogIn)}>
            Log in
          </button>
          <button type="button" role="menuitem" onClick={() => choose(onMakeProfile)}>
            Make profile
          </button>
        </div>
      )}
    </div>
  );
}
