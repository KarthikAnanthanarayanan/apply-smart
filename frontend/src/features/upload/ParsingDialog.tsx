import { TickIcon } from "../../components/Icons";

export interface ParsingState {
  kind: "parsing";
  file: string;
  step: number;
}

export const PARSING_STEPS = [
  "Reading your resume",
  "Finding your experience and projects",
  "Pulling out your skills",
  "Working out roles that suit you",
];

export function ParsingDialog({ state }: { state: ParsingState }) {
  const share = (state.step + 1) / PARSING_STEPS.length;
  return (
    <>
      <h2 id="m-h" style={{ margin: 0, font: "700 22px var(--display)" }}>
        Reading your resume
      </h2>
      <p style={{ margin: 0, color: "var(--slate)", overflowWrap: "anywhere" }}>{state.file}</p>
      <div
        className="progress"
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
      >
        <span style={{ transform: `scaleX(${share.toFixed(3)})` }} />
      </div>
      <ol className="msteps">
        {PARSING_STEPS.map((step, i) => {
          const done = state.step > i;
          const current = state.step === i;
          return (
            <li key={step} className={done ? "done" : current ? "cur" : ""}>
              <span aria-hidden="true">{done && <TickIcon />}</span>
              {step}
              <span className="sr">{done ? ", done" : current ? ", in progress" : ""}</span>
            </li>
          );
        })}
      </ol>
    </>
  );
}
