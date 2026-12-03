import { useEffect, useRef, useState } from "react";
import { stillMotion } from "../lib/motion";

type Mode = "type" | "hold" | "delete";

const DELETE_MS = 24;
const BEFORE_TYPING_MS = 280;
const FIRST_HOLD_MS = 3400;
const HOLD_MS = 2400;

function typingMs(typed: string): number {
  if (typed === ",") return 220;
  if (typed === " ") return 70;
  return 42 + Math.random() * 38;
}

interface Props {
  id: string;
  className: string;
  lines: string[];
  state: string; // a new state clears the line shown and starts again from its first line
}

// A heading that types a line, holds it, deletes it and types the next, with a blinking caret while it holds. Screen
// readers get the first line, and with reduced motion that's all anyone sees. Lines can change as it runs (counts
// going up): the line being typed finishes first.
export function Typewriter({ id, className, lines, state }: Props) {
  const steady = lines[0] ?? "";
  const run = useRef({ shown: "", target: steady, index: 0, mode: "type" as Mode, state: "", lines });
  run.current.lines = lines;
  const [frame, setFrame] = useState({ shown: "", holding: false });
  const still = stillMotion();

  useEffect(() => {
    if (still) return;
    const r = run.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const paint = () => setFrame({ shown: r.shown, holding: r.mode === "hold" });
    const tick = () => {
      if (r.mode === "delete") {
        if (r.shown) {
          r.shown = r.shown.slice(0, -1);
          paint();
          timer = setTimeout(tick, DELETE_MS);
          return;
        }
        r.mode = "type";
        r.target = r.lines[r.index % r.lines.length] ?? "";
        paint();
        timer = setTimeout(tick, BEFORE_TYPING_MS);
        return;
      }
      if (r.mode === "type") {
        if (!r.target.startsWith(r.shown)) {
          r.mode = "delete";
          tick();
          return;
        }
        if (r.shown.length < r.target.length) {
          r.shown = r.target.slice(0, r.shown.length + 1);
          paint();
          timer = setTimeout(tick, typingMs(r.shown.slice(-1)));
          return;
        }
        r.mode = "hold";
        paint();
        timer = setTimeout(tick, r.index % r.lines.length === 0 ? FIRST_HOLD_MS : HOLD_MS);
        return;
      }
      r.index = (r.index + 1) % r.lines.length;
      r.mode = "delete";
      tick();
    };
    if (r.state !== state) {
      r.state = state;
      r.index = 0;
      r.target = r.lines[0] ?? "";
      r.mode = r.shown ? "delete" : "type";
    }
    tick();
    return () => clearTimeout(timer);
  }, [state, still]);

  return (
    <h1 id={id} className={`${className} tw-h${still || frame.holding ? "" : " tw-busy"}`}>
      <span className="sr">{steady}</span>
      <span className="tw-text" aria-hidden="true">
        {still ? steady : frame.shown}
      </span>
      <span className="tw-caret" aria-hidden="true" />
    </h1>
  );
}
