export function SearchNotUnderstood({ asked }: { asked: string }) {
  return (
    <div className="lp-reply" role="status" aria-live="polite">
      <p className="lp-reply-you">“{asked}”</p>
      <p className="lp-reply-me">I couldn’t turn that into a search. Try naming a role, a company or a place.</p>
    </div>
  );
}
