import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { stillMotion } from "../../lib/motion";

// States that have played this session: coming back to one shows its last line without typing it again.
const played = new Set<string>();
const widths = new Map<string, number>();
let canvas: CanvasRenderingContext2D | null = null;

type Run = {
  shown: string;
  target: string;
  index: number;
  mode: "type" | "hold" | "delete";
  done: boolean;
  state: string;
  lines: string[];
  settle: boolean;
};
type SetFrame = (frame: Pick<Run, "shown" | "mode" | "done">) => void;

function paint(r: Run, setFrame: SetFrame) {
  setFrame({ shown: r.shown, mode: r.mode, done: r.done });
}

function tick(r: Run, setFrame: SetFrame, timer: { id?: ReturnType<typeof setTimeout> }) {
  if (r.mode === "delete") {
    const next = r.lines[r.index % r.lines.length] ?? "";
    if (r.shown && !next.startsWith(r.shown)) {
      r.shown = r.shown.slice(0, -1);
      paint(r, setFrame);
      timer.id = setTimeout(() => tick(r, setFrame, timer), 20);
      return;
    }
    r.mode = "type";
    r.target = next;
    paint(r, setFrame);
    timer.id = setTimeout(() => tick(r, setFrame, timer), 160);
    return;
  }
  if (r.mode === "type") {
    if (!r.target.startsWith(r.shown)) {
      r.mode = "delete";
      tick(r, setFrame, timer);
      return;
    }
    if (r.shown.length < r.target.length) {
      r.shown = r.target.slice(0, r.shown.length + 1);
      paint(r, setFrame);
      const typed = r.shown.slice(-1);
      timer.id = setTimeout(() => tick(r, setFrame, timer), typed === "," ? 150 : typed === " " ? 50 : 28 + Math.random() * 26);
      return;
    }
    r.mode = "hold";
    if (r.settle && r.index === r.lines.length - 1) {
      r.done = true;
      played.add(r.state);
      paint(r, setFrame);
      return;
    }
    paint(r, setFrame);
    timer.id = setTimeout(() => tick(r, setFrame, timer), r.index % r.lines.length === 0 ? 2100 : 1800);
    return;
  }
  r.index = (r.index + 1) % r.lines.length;
  r.mode = "delete";
  tick(r, setFrame, timer);
}

// A heading that types a line, holds it, deletes back to what the next line shares and types the rest. It plays a
// state once and settles on its last line. It stays on one line: its size comes from the longest line, so nothing
// under it moves as it types. Screen readers get one steady line (the last, or the first while it keeps going), and
// with reduced motion that's all anyone sees.
export function Typewriter({
  id,
  className,
  lines,
  state,
  settle,
}: {
  id: string;
  className: string;
  lines: string[];
  state: string; // a new state clears the line shown and starts again from its first line
  settle: boolean; // stop on the last line once it's typed; otherwise keep going round
}) {
  const steady = (settle ? lines[lines.length - 1] : lines[0]) ?? "";
  const still = stillMotion();
  const heading = useRef<HTMLHeadingElement>(null);
  const seen = played.has(state);
  const run = useRef<Run>({
    shown: seen ? steady : "",
    target: "",
    index: 0,
    mode: seen ? "hold" : "type",
    done: seen,
    state: "",
    lines,
    settle,
  });
  run.current.lines = lines;
  run.current.settle = settle;
  const [frame, setFrame] = useState(() => ({ shown: run.current.shown, mode: run.current.mode, done: run.current.done }));

  const fit = useCallback(() => {
    const h = heading.current;
    if (!h) return;
    h.style.fontSize = "";
    const room = h.clientWidth - 8;
    if (room <= 0) return;
    const style = getComputedStyle(h);
    const max = parseFloat(style.fontSize) || 32;
    // The widest line, in em, measured in the heading's own font. Measures are forgotten whenever a font finishes loading.
    const face = `${style.fontWeight} 100px ${style.fontFamily}`;
    canvas ??= document.createElement("canvas").getContext("2d");
    if (!canvas) return;
    let widest = 0;
    for (const line of run.current.lines) {
      const k = `${face}|${line}`;
      if (!widths.has(k)) {
        canvas.font = face;
        widths.set(k, canvas.measureText(line).width / 100);
      }
      widest = Math.max(widest, widths.get(k)!);
    }
    if (!widest) return;
    const size = Math.max(15, Math.min(max, room / widest));
    if (size < max) h.style.fontSize = `${size.toFixed(1)}px`;
  }, []);

  const linesKey = lines.join("\n");
  useLayoutEffect(fit, [fit, linesKey]);

  useEffect(() => {
    let raf = 0;
    const listening = new AbortController();
    window.addEventListener(
      "resize",
      () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          fit();
        });
      },
      { passive: true, signal: listening.signal },
    );
    document.fonts?.addEventListener(
      "loadingdone",
      () => {
        widths.clear();
        fit();
      },
      { signal: listening.signal },
    );
    void document.fonts?.ready.then(fit);
    return () => {
      listening.abort();
      cancelAnimationFrame(raf);
    };
  }, [fit]);

  useEffect(() => {
    if (still) return;
    const r = run.current;
    const timer: { id?: ReturnType<typeof setTimeout> } = {};
    if (r.state !== state) {
      r.state = state;
      if (played.has(state)) {
        r.index = r.lines.length - 1;
        r.shown = r.lines[r.index] ?? "";
        r.mode = "hold";
        r.done = true;
        paint(r, setFrame);
        return;
      }
      r.index = 0;
      r.target = r.lines[0] ?? "";
      r.mode = r.shown ? "delete" : "type";
      r.done = false;
    }
    if (!r.done) tick(r, setFrame, timer);
    return () => clearTimeout(timer.id);
  }, [state, still]);

  const busy = !still && frame.mode !== "hold";
  return (
    <h1 ref={heading} id={id} className={`${className} tw-h${busy ? " tw-busy" : ""}${frame.done ? " tw-done" : ""}`}>
      <span className="sr">{steady}</span>
      <span className="tw-text" aria-hidden="true">
        {still ? steady : frame.shown}
      </span>
      <span className="tw-caret" aria-hidden="true" />
    </h1>
  );
}
