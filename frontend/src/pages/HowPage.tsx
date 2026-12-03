import type { Stats } from "../api/jobs";
import { StarIcon } from "../components/Icons";

const number = (n: number) => n.toLocaleString("en-AU");

interface Props {
  stats: Stats | null;
  scored: number | null; // the user's matches, once they have a confirmed profile
}

export function HowPage({ stats, scored }: Props) {
  const jobs = stats ? number(stats.jobs) : "—";
  const employers = stats ? number(stats.employers) : "—";
  return (
    <>
      <section className="narrow" aria-labelledby="how-h">
        <div className="card how">
          <div className="how-top">
            <span className="ai-badge">
              <StarIcon />
              AI-powered
            </span>
            <h1 id="how-h" className="title">
              Only jobs worth your time
            </h1>
          </div>
          <p className="lede" style={{ textAlign: "center", margin: "0 auto" }}>
            Every night, our AI scores new roles against <u>your</u> profile.
          </p>
          <div className="stats">
            <div className="stat">
              <b>{jobs}</b>
              <span>jobs read nightly</span>
            </div>
            <div className="stat">
              <b>{employers}</b>
              <span>employer sites</span>
            </div>
            {scored !== null && (
              <div className="stat">
                <b>{number(scored)}</b>
                <span>scored for you</span>
              </div>
            )}
          </div>
          <ol className="steps">
            <li className="step">
              <em>01</em>
              <strong>Read</strong>
              <small>{employers} employer career sites, checked every night.</small>
            </li>
            <li className="step">
              <em>02</em>
              <strong>Understood</strong>
              <small>Every job title compared by meaning with the roles you want.</small>
            </li>
            <li className="step">
              <em>03</em>
              <strong>Shortlisted</strong>
              <small>Every role close to the ones you want: at least 250.</small>
            </li>
            <li className="step">
              <em>04</em>
              <strong>Scored</strong>
              <small>AI rates each one out of 100 and flags any dealbreakers.</small>
            </li>
          </ol>
        </div>
      </section>
      <div style={{ height: 48 }} />
    </>
  );
}
