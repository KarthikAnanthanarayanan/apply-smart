import { StepMark } from "./StepMark";

export interface WorkingState {
  kind: "working";
  title: string;
  sub: string;
  steps: string[];
  step: number;
}

export function WorkingDialog({ state }: { state: WorkingState }) {
  const progress = (state.step + 1) / state.steps.length;
  return (
    <>
      <h2 id="m-h" className="lp-mtitle">
        {state.title}
      </h2>
      <p style={{ margin: 0, maxWidth: 380, fontSize: 15, lineHeight: 1.5, color: "var(--slate)", overflowWrap: "anywhere" }}>
        {state.sub}
      </p>
      <div
        className="lp-progress"
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
      >
        <span style={{ transform: `scaleX(${progress.toFixed(3)})` }} />
      </div>
      <ol
        role="status"
        aria-label="Steps"
        style={{
          margin: "8px 0 0",
          padding: 0,
          listStyle: "none",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          alignSelf: "stretch",
          textAlign: "left",
        }}
      >
        {state.steps.map((label, i) => {
          const done = state.step > i;
          const current = state.step === i;
          const colour = done ? "var(--ink)" : current ? "var(--navy)" : "var(--slate)";
          return (
            <li
              key={label}
              style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 15, color: colour, transition: "color 240ms var(--ease)" }}
            >
              <StepMark done={done} />
              {label}
              <span className="lp-sr">{done ? ", done" : current ? ", in progress" : ""}</span>
            </li>
          );
        })}
      </ol>
    </>
  );
}
