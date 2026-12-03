import type { View } from "../lib/router";

export function SiteFooter({ go }: { go: (view: View) => void }) {
  return (
    <footer className="footer">
      <nav aria-label="Legal">
        <a
          className="flink"
          href="#privacy"
          onClick={(e) => {
            e.preventDefault();
            go("privacy");
          }}
        >
          Privacy Policy
        </a>
      </nav>
      <p>© 2026 Apply Smart</p>
    </footer>
  );
}
