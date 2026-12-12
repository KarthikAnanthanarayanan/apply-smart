import { stillMotion } from "./motion";

const COLOURS = ["#1A66DB", "#8DB6F7", "#B7A5EE", "#F4C58A", "#86D3A8", "#C9DBFB"];

function frame(
  now: number,
  last: number,
  start: number,
  bits: {
    x: number;
    y: number;
    vx: number;
    vy: number;
    w: number;
    h: number;
    r: number;
    vr: number;
    colour: string;
    round: boolean;
    sway: number;
  }[],
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  dpr: number,
) {
  const t = now - start;
  const dt = Math.min(2.2, (now - last) / 16.67);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = 0.92 * Math.max(0, 1 - Math.max(0, t - 1400) / 900);
  const drag = Math.pow(0.985, dt);
  for (const b of bits) {
    b.vy += 0.15 * dt;
    b.vx *= drag;
    b.vy *= drag;
    b.x += (b.vx + Math.sin(t / 280 + b.sway) * 0.6) * dt;
    b.y += b.vy * dt;
    b.r += b.vr * dt;
    ctx.setTransform(dpr, 0, 0, dpr, b.x * dpr, b.y * dpr);
    ctx.rotate(b.r);
    ctx.fillStyle = b.colour;
    if (b.round) {
      ctx.beginPath();
      ctx.arc(0, 0, b.h / 2 + 0.5, 0, 6.2832);
      ctx.fill();
    } else ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * Math.abs(Math.cos(b.r * 2)) + 1);
  }
  if (t < 2300 && document.visibilityState === "visible") requestAnimationFrame((next) => frame(next, now, start, bits, ctx, canvas, dpr));
  else canvas.remove();
}

// Confetti across the page once a shortlist is ready, bursting up from the headline, which lifts a little at the same
// moment. Nothing with reduced motion.
export function celebrate(): void {
  if (stillMotion()) return;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:60";
  document.body.appendChild(canvas);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const card = document.querySelector<HTMLElement>(".jobs-card");
  const box = card ? card.getBoundingClientRect() : { left: W / 2, width: 0, top: H * 0.3 };
  const ox = box.left + box.width / 2;
  const oy = Math.max(48, Math.min(H * 0.55, box.top + 28));
  const count = Math.round(Math.min(96, Math.max(48, W / 11)));
  const spread = W < 600 ? 0.75 : 1.3;
  const bits = Array.from({ length: count }, (_, i) => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 2.3;
    const speed = 4 + Math.random() * 8;
    return {
      x: ox + (Math.random() - 0.5) * box.width * 0.4,
      y: oy,
      vx: Math.cos(angle) * speed * spread,
      vy: Math.sin(angle) * speed,
      w: 5 + Math.random() * 5,
      h: 3 + Math.random() * 4,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.22,
      colour: COLOURS[i % COLOURS.length]!,
      round: i % 3 === 0,
      sway: Math.random() * 6.28,
    };
  });
  const start = performance.now();
  requestAnimationFrame((now) => frame(now, start, start, bits, ctx, canvas, dpr));
  card?.animate?.([{ transform: "scale(1)" }, { transform: "scale(1.012)" }, { transform: "scale(1)" }], {
    duration: 560,
    easing: "cubic-bezier(.22,1,.36,1)",
  });
}
