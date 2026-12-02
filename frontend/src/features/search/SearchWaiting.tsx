export function SearchWaiting({ asked }: { asked: string }) {
  return (
    <div className="lp-reply" role="status">
      <p className="lp-reply-you">“{asked}”</p>
      <p className="lp-reply-me">
        <span className="lp-aibusy-dot" aria-hidden="true" />
        Looking through today’s roles…
      </p>
    </div>
  );
}
