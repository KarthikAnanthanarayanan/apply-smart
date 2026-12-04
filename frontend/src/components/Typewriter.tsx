import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { stillMotion } from "../lib/motion";

type Mode = "type" | "hold" | "delete";

const DELETE_MS = 20;
const BEFORE_TYPING_MS = 160;
const FIRST_HOLD_MS = 2100;
const HOLD_MS = 1800;
const MIN_SIZE_PX = 15;
const CARET_ROOM_PX = 8;

function typingMs(typed: string): number {
  if (typed === ",") return 150;
  if (typed === " ") return 50;
  return 28 + Math.random() * 26;
}

// States that have played this session: coming back to one shows its last line without typing it again.
const played = new Set<string>();
const widths = new Map<string, number>();
let canvas: CanvasRenderingContext2D | null = null;

// The widest line, in em, measured in the heading's own font. Measures are forgotten whenever a font finishes loading.
function widestEm(heading: HTMLElement, lines: string[]): number {
  const style = getComputedStyle(heading);
  const face = `${style.fontWeight} 100px ${style.fontFamily}`;
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas) return 0;
  let widest = 0;
  for (const line of lines) {
    const k = `${face}|${line}`;
    if (!widths.has(k)) {
      canvas.font = face;
      widths.set(k, canvas.measureText(line).width / 100);
    }
    widest = Math.max(widest, widths.get(k)!);
  }
  return widest;
}

interface Props {
  id: string;
  className: string;
  lines: string[];
  state: string; // a new state clears the line shown and starts again from its first line
  settle: boolean; // stop on the last line once it's typed; otherwise keep going round
}

// A heading that types a line, holds it, deletes back to what the next line shares and types the rest. It plays a
// state once and settles on its last line. It stays on one line: its size comes from the longest line, so nothing
// under it moves as it types. Screen readers get one steady line (the last, or the first while it keeps going), and
// with reduced motion that's all anyone sees.
export function Typewriter({ id, className, lines, state, settle }: Props) {
  const steady = (settle ? lines[lines.length - 1] : lines[0]) ?? "";
  const still = stillMotion();
  const heading = useRef<HTMLHeadingElement>(null);
  const seen = played.has(state);
  const run = useRef({
    shown: seen ? steady : "",
    target: "",
    index: 0,
    mode: (seen ? "hold" : "type") as Mode,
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
    const room = h.clientWidth - CARET_ROOM_PX;
    if (room <= 0) return;
    const max = parseFloat(getComputedStyle(h).fontSize) || 32;
    const widest = widestEm(h, run.current.lines);
    if (!widest) return;
    const size = Math.max(MIN_SIZE_PX, Math.min(max, room / widest));
    if (size < max) h.style.fontSize = `${size.toFixed(1)}px`;
  }, []);

  const linesKey = lines.join("\n");
  useLayoutEffect(fit, [fit, linesKey]);

  useEffect(() => {
    let raf = 0;
    const onResize = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        fit();
      });
    };
    const onFonts = () => {
      widths.clear();
      fit();
    };
    window.addEventListener("resize", onResize, { passive: true });
    document.fonts?.addEventListener("loadingdone", onFonts);
    void document.fonts?.ready.then(fit);
    return () => {
      window.removeEventListener("resize", onResize);
      document.fonts?.removeEventListener("loadingdone", onFonts);
      cancelAnimationFrame(raf);
    };
  }, [fit]);

  useEffect(() => {
    if (still) return;
    const r = run.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const paint = () => setFrame({ shown: r.shown, mode: r.mode, done: r.done });
    const tick = () => {
      if (r.mode === "delete") {
        const next = r.lines[r.index % r.lines.length] ?? "";
        if (r.shown && !next.startsWith(r.shown)) {
          r.shown = r.shown.slice(0, -1);
          paint();
          timer = setTimeout(tick, DELETE_MS);
          return;
        }
        r.mode = "type";
        r.target = next;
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
        if (r.settle && r.index === r.lines.length - 1) {
          r.done = true;
          played.add(r.state);
          paint();
          return;
        }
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
      if (played.has(state)) {
        r.index = r.lines.length - 1;
        r.shown = r.lines[r.index] ?? "";
        r.mode = "hold";
        r.done = true;
        paint();
        return;
      }
      r.index = 0;
      r.target = r.lines[0] ?? "";
      r.mode = r.shown ? "delete" : "type";
      r.done = false;
    }
    if (!r.done) tick();
    return () => clearTimeout(timer);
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
