import { forwardRef } from "react";

export const Hero = forwardRef<HTMLElement, { artMax: string }>(function Hero({ artMax }, ref) {
  return (
    <section aria-hidden="true" className="lp-hero" ref={ref}>
      <svg className="lp-ridge" viewBox="0 0 1440 200" preserveAspectRatio="none">
        <path
          className="lp-px"
          data-f="0.06"
          d="M0 200V104L160 70L300 112L460 78L620 118L820 118L980 72L1140 108L1300 66L1440 98V200Z"
          fillOpacity="0.10"
          style={{ fill: "var(--navy)" }}
        />
        <path
          className="lp-px"
          data-f="0.03"
          d="M0 200V142L220 112L420 150L640 128L820 150L1040 124L1240 148L1440 130V200Z"
          fillOpacity="0.16"
          style={{ fill: "var(--navy)" }}
        />
      </svg>
      <div className="lp-art" style={{ maxWidth: artMax }}>
        <svg
          viewBox="0 0 1000 420"
          preserveAspectRatio="xMidYMax meet"
          style={{ display: "block", width: "100%", height: "auto", overflow: "visible" }}
        >
          <path d="M60 420L250 222L330 252L500 52L640 212L720 182L940 420Z" style={{ fill: "var(--navy)" }} />
          <path d="M500 52L640 212L720 182L940 420L660 420Z" fillOpacity="0.08" style={{ fill: "var(--surface)" }} />
          <path
            id="lp-trail-path"
            d="M300 338C380 330 430 318 400 300S330 270 390 252S520 236 470 214S400 190 450 170S540 150 505 128S470 108 500 96"
            fill="none"
            strokeWidth="2"
            strokeDasharray="2 7"
            strokeLinecap="round"
            opacity="0.85"
            style={{ stroke: "var(--surface)" }}
          />
          <g id="lp-climber" transform="translate(390 252) scale(1.7 1.7)">
            <g className="lp-bob" fill="none" strokeLinecap="round" strokeLinejoin="round">
              <rect x="-8" y="-16" width="9" height="11" rx="3" style={{ fill: "var(--navy)" }} />
              <circle cx="1" cy="-17.5" r="4.6" style={{ fill: "var(--navy)" }} />
              <path
                d="M0 -14L-1 -6M-1 -6L-4 0.5M-1 -6L3 -2L4 -1.5M0 -12L4 -15M0 -12L-3 -9M4 -15L7 -6"
                strokeWidth="5.5"
                style={{ stroke: "var(--navy)" }}
              />
              <rect x="-6" y="-14" width="5" height="7" rx="1.5" style={{ fill: "var(--brand)" }} />
              <circle cx="1" cy="-17.5" r="2.6" style={{ fill: "var(--surface)" }} />
              <path
                d="M0 -14L-1 -6M-1 -6L-4 0.5M-1 -6L3 -2L4 -1.5M0 -12L4 -15M0 -12L-3 -9"
                strokeWidth="2"
                style={{ stroke: "var(--surface)" }}
              />
              <path d="M4 -15L7 -6" strokeWidth="1.4" style={{ stroke: "var(--surface)" }} />
            </g>
          </g>
          <path d="M500 52V18" strokeWidth="2" strokeLinecap="round" style={{ stroke: "var(--navy)" }} />
          <path className="lp-flag" d="M500 18h24l-6 7 6 7H500z" style={{ fill: "var(--brand)" }} />
          <g id="lp-rocket">
            <path
              d="M712 316C760 268 800 226 842 182"
              fill="none"
              strokeWidth="1.2"
              strokeLinecap="round"
              strokeDasharray="1 7"
              opacity="0.5"
              style={{ stroke: "var(--navy)" }}
            />
            <g transform="translate(856 166) rotate(45)">
              <path
                d="M0 -22C7.5 -13.5 8.5 -2 7 10H-7C-8.5 -2 -7.5 -13.5 0 -22Z"
                strokeWidth="2"
                strokeLinejoin="round"
                style={{ fill: "var(--surface)", stroke: "var(--navy)" }}
              />
              <circle cx="0" cy="-7" r="3.2" style={{ fill: "var(--brand)" }} />
              <path d="M-7 3L-12.5 12L-7 9.5Z" style={{ fill: "var(--navy)" }} />
              <path d="M7 3L12.5 12L7 9.5Z" style={{ fill: "var(--navy)" }} />
              <path d="M-3.5 11Q0 20 3.5 11Z" style={{ fill: "var(--brand)" }} />
            </g>
          </g>
        </svg>
      </div>
      <svg className="lp-foot" viewBox="0 0 1440 100" preserveAspectRatio="none">
        <path d="M0 100V58C220 40 460 66 720 52S1200 40 1440 56V100Z" style={{ fill: "var(--surface)" }} />
        <path d="M0 100V80C260 68 520 90 760 78S1220 70 1440 82V100Z" style={{ fill: "var(--surface)" }} />
      </svg>
    </section>
  );
});
