import type { ReactNode } from "react";

export function FloatingBar({ children }: { children: ReactNode }) {
  return (
    <div className="fbar-wrap">
      <div className="fbar" role="region" aria-label="Actions">
        {children}
      </div>
    </div>
  );
}
