import type { MouseEvent } from "react";
import { stillMotion } from "../lib/motion";
import type { View } from "../lib/router";
import { PRIVACY_POLICY } from "./privacyPolicy";

// The policy is static markup; its contents links scroll to their section and Back to jobs goes home.
export function PrivacyPage({ go }: { go: (view: View) => void }) {
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-scroll], [data-nav]");
    if (!target) return;
    if (target.dataset.nav) {
      event.preventDefault();
      go("jobs");
      return;
    }
    const section = document.getElementById(target.dataset.scroll ?? "");
    if (!section) return;
    section.scrollIntoView({ behavior: stillMotion() ? "auto" : "smooth", block: "start" });
    section.setAttribute("tabindex", "-1");
    section.focus({ preventScroll: true });
  };
  return <div onClick={onClick} dangerouslySetInnerHTML={{ __html: PRIVACY_POLICY }} />;
}
