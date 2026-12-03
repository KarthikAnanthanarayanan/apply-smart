export function SiteFooter() {
  return (
    <footer className="lp-footer">
      <nav aria-label="Legal">
        <a href="/privacy.html">Privacy Policy</a>
        <a href="/terms.html">Terms of Use</a>
      </nav>
      <p>© {new Date().getFullYear()} Apply Smart</p>
    </footer>
  );
}
