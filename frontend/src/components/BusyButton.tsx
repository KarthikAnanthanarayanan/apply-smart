import type { ButtonHTMLAttributes } from "react";

// A button for something that takes a moment: while busy it shows a spinner and ignores clicks.
export function BusyButton({ busy, className = "", children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { busy: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      className={`${className}${busy ? " is-busy" : ""}`}
      disabled={busy || rest.disabled}
      aria-busy={busy || undefined}
    >
      <span style={{ display: "contents" }}>{children}</span>
    </button>
  );
}
