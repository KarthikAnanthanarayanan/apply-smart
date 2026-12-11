import { useEffect, useRef, useState } from "react";
import type { View } from "../lib/router";
import { CreateProfileIcon, LogInIcon, LogoIcon, ProfileIcon, SignOutIcon, StarIcon } from "./Icons";

// The account menu hangs from "Profile ▾" when signed out (Log in, Create profile) and from the initials when signed
// in (Your profile, Sign out). Opening it focuses the first item; the arrow keys, Home and End move through it; Escape
// closes it and returns focus; Tab or a click elsewhere closes it.
export function Header({
  view,
  signedIn,
  initials,
  go,
  onLogIn,
  onSignOut,
}: {
  view: View;
  signedIn: boolean;
  initials: string;
  go: (view: View) => void;
  onLogIn: () => void;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const items = signedIn
    ? [
        { label: "Your profile", icon: ProfileIcon, run: () => go("profile") },
        { label: "Sign out", icon: SignOutIcon, run: onSignOut },
      ]
    : [
        { label: "Log in", icon: LogInIcon, run: onLogIn },
        { label: "Create profile", icon: CreateProfileIcon, run: () => go("profile") },
      ];

  useEffect(() => {
    if (!open) return;
    const list = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    list()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      const all = list();
      const at = all.indexOf(document.activeElement as HTMLElement);
      const move = (to: number) => {
        event.preventDefault();
        all[(to + all.length) % all.length]?.focus();
      };
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      } else if (event.key === "ArrowDown") move(at + 1);
      else if (event.key === "ArrowUp") move(at - 1);
      else if (event.key === "Home") move(0);
      else if (event.key === "End") move(all.length - 1);
      else if (event.key === "Tab") setOpen(false);
    };
    const onClick = (event: MouseEvent) => {
      if (!(event.target as Element).closest?.("#pmenu, #cta, #avatar")) setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("click", onClick, true);
    };
  }, [open]);

  // Signing in or out swaps the button the menu hangs from.
  useEffect(() => setOpen(false), [signedIn]);

  const menuButton = {
    ref: trigger,
    type: "button" as const,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "aria-controls": open ? "pmenu" : undefined,
    onClick: () => setOpen((was) => !was),
  };

  return (
    <header className="hdr">
      <div className="top">
        <a
          href="#jobs"
          className="brand"
          id="home"
          aria-label="ApplyAhead, go to Jobs"
          onClick={(e) => {
            e.preventDefault();
            go("jobs");
          }}
        >
          <LogoIcon />
          <span className="brand-name">ApplyAhead</span>
        </a>
        <div className="navr">
          <nav className="links" aria-label="Main">
            <button
              type="button"
              className="link"
              id="nav-jobs"
              aria-current={view === "jobs" ? "page" : "false"}
              onClick={() => go("jobs")}
            >
              Jobs
            </button>
            <button
              type="button"
              className="link"
              id="nav-how"
              aria-current={view === "how" ? "page" : "false"}
              aria-label="Why you’re ahead"
              onClick={() => go("how")}
            >
              <StarIcon />
              <span>Why you’re ahead</span>
            </button>
          </nav>
          <div className="pmenu-wrap">
            {signedIn ? (
              <button {...menuButton} className="avatar" id="avatar" aria-current={view === "profile" ? "page" : "false"}>
                <span>{initials}</span>
                <b className="sr"> Account menu</b>
              </button>
            ) : (
              <button {...menuButton} className="cta pbtn" id="cta">
                Profile
                <svg
                  className="chev"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
            )}
            {open && (
              <div className="pmenu" id="pmenu" role="menu" aria-label="Account" ref={menu}>
                {items.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      trigger.current?.focus({ preventScroll: true });
                      item.run();
                    }}
                  >
                    <item.icon />
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
