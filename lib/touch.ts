// Touch gestures → game keys (mobile).
//   drag left/right   move one cell per `cell × 1/sens` px of finger travel (the piece follows the finger)
//   fast side flick   shift all the way to the wall (like DAS)
//   tap               rotate: right half clockwise, left half counter-clockwise
//   swipe up          hold
//   two-finger swipe up   undo
//   flick down        hard drop
//   slow drag down    soft drop, held until the finger lifts (then drag sideways to tuck)
// Every finger is tracked on its own, so one thumb can drag while the other taps to rotate.
import type { GameKey } from "./engine/engine";

export interface TouchSink {
  /** Instant press + release (moves, rotations, hold, hard drop). */
  tap(key: GameKey): void;
  down(key: GameKey): void;
  up(key: GameKey): void;
  /** Shift to the wall in one go (left = -1, right = 1). */
  toWall(dir: -1 | 1): void;
  /** Two-finger swipe up. */
  undo(): void;
}

export interface TouchTuning {
  /** On-screen size of one board cell, in CSS px. */
  cellPx: () => number;
  /** Horizontal drag sensitivity multiplier. */
  sens: () => number;
  /** Downward speed (px/ms) that counts as a hard-drop flick. */
  flick: () => number;
  /** Sideways speed (px/ms) that sends the piece to the wall. */
  wallFlick: () => number;
}

interface Gesture {
  x0: number;
  y0: number;
  t0: number;
  /** x where the last horizontal step was taken */
  ax: number;
  axis: "h" | "v" | null;
  /** already sent to this wall during the gesture */
  wall: -1 | 0 | 1;
  /** the other finger of a two-finger gesture (both landed together) */
  pair: Gesture | null;
  acted: boolean;
  soft: boolean;
  held: boolean;
  done: boolean;
  samples: { x: number; y: number; t: number }[];
}

const SLOP = 10; // px of movement before a touch stops being a tap
const TAP_MS = 320;
const VEL_WINDOW = 70; // ms used to measure flick speed
const PAIR_MS = 250; // two fingers landing this close together form one two-finger gesture

function velocity(g: Gesture): { vx: number; vy: number } {
  const s = g.samples;
  const last = s[s.length - 1];
  let first = last;
  for (let i = s.length - 1; i >= 0; i--) {
    first = s[i];
    if (last.t - s[i].t >= VEL_WINDOW) break;
  }
  const dt = Math.max(1, last.t - first.t);
  return { vx: (last.x - first.x) / dt, vy: (last.y - first.y) / dt };
}

export function attachTouch(el: HTMLElement, sink: TouchSink, tune: TouchTuning): () => void {
  const gs = new Map<number, Gesture>();

  const onDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {}
    const t = e.timeStamp || performance.now();
    const g: Gesture = {
      x0: e.clientX,
      y0: e.clientY,
      t0: t,
      ax: e.clientX,
      axis: null,
      wall: 0,
      pair: null,
      acted: false,
      soft: false,
      held: false,
      done: false,
      samples: [{ x: e.clientX, y: e.clientY, t }],
    };
    // a second finger that lands right after an idle first one → two-finger gesture
    for (const o of gs.values()) {
      if (!o.pair && !o.done && !o.acted && t - o.t0 < PAIR_MS) {
        o.pair = g;
        g.pair = o;
        break;
      }
    }
    gs.set(e.pointerId, g);
  };

  const onMove = (e: PointerEvent) => {
    const g = gs.get(e.pointerId);
    if (!g || g.done) return;
    e.preventDefault();
    const pts = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    const now = e.timeStamp || performance.now();
    for (const p of pts.length ? pts : [e]) g.samples.push({ x: p.clientX, y: p.clientY, t: p.timeStamp || now });
    while (g.samples.length > 2 && now - g.samples[0].t > 200) g.samples.shift();

    const x = e.clientX,
      y = e.clientY;
    const dx = x - g.x0,
      dy = y - g.y0;
    const cell = tune.cellPx();

    // two fingers: only a swipe up (undo) counts
    if (g.pair) {
      const o = g.pair;
      const oy = o.samples[o.samples.length - 1].y - o.y0;
      if (dy < -cell * 1.2 && oy < -cell * 0.8) {
        sink.undo();
        g.done = o.done = true;
      }
      return;
    }
    if (!g.axis && Math.hypot(dx, dy) > SLOP) {
      g.axis = Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
      g.ax = g.x0;
    }
    if (!g.axis) return;

    // hard drop: a fast downward flick, from any gesture (so "slide over, then flick" is one motion)
    const { vx, vy } = velocity(g);
    const recentDy = g.samples[g.samples.length - 1].y - g.samples[0].y;
    if (vy > tune.flick() && vy > Math.abs(vx) * 1.6 && recentDy > cell * 0.9) {
      if (g.soft) sink.up("softDrop");
      sink.tap("hardDrop");
      g.done = true;
      g.acted = true;
      return;
    }

    // horizontal: the piece follows the finger
    if (g.axis === "h" || g.soft) {
      // a fast sideways flick goes straight to the wall
      const recentDx = g.samples[g.samples.length - 1].x - g.samples[0].x;
      const dir = vx > 0 ? 1 : -1;
      if (Math.abs(vx) > tune.wallFlick() && Math.abs(vx) > Math.abs(vy) * 1.6 && Math.abs(recentDx) > cell * 1.5 && g.wall !== dir) {
        sink.toWall(dir);
        g.wall = dir;
        g.ax = x;
        g.acted = true;
      }
      const step = Math.max(8, cell / Math.max(0.1, tune.sens()));
      while (x - g.ax >= step) {
        if (g.wall !== 1) sink.tap("moveRight");
        g.wall = g.wall === -1 ? 0 : g.wall;
        g.ax += step;
        g.acted = true;
      }
      while (g.ax - x >= step) {
        if (g.wall !== -1) sink.tap("moveLeft");
        g.wall = g.wall === 1 ? 0 : g.wall;
        g.ax -= step;
        g.acted = true;
      }
    }

    if (g.axis === "v") {
      // swipe up: hold (once per gesture)
      if (!g.held && dy < -cell * 1.2) {
        sink.tap("hold");
        g.held = true;
        g.acted = true;
        g.done = true;
        return;
      }
      // slow drag down: soft drop until the finger lifts
      if (!g.soft && dy > cell * 1.1 && vy < tune.flick() * 0.6 && now - g.t0 > 90) {
        sink.down("softDrop");
        g.soft = true;
        g.acted = true;
        g.ax = x;
      }
    }
  };

  const end = (e: PointerEvent, cancelled: boolean) => {
    const g = gs.get(e.pointerId);
    if (!g) return;
    gs.delete(e.pointerId);
    if (g.pair) {
      // the other finger can't start a gesture of its own once this one lifts
      g.pair.done = true;
      return;
    }
    if (g.soft) sink.up("softDrop");
    if (g.done || cancelled) return;
    const now = e.timeStamp || performance.now();
    if (!g.acted && !g.axis && now - g.t0 < TAP_MS) {
      const r = el.getBoundingClientRect();
      sink.tap(g.x0 >= r.left + r.width / 2 ? "rotateCW" : "rotateCCW");
      return;
    }
    // a short flick that ended before it was recognised mid-move
    if (!g.soft && g.axis === "v") {
      g.samples.push({ x: e.clientX, y: e.clientY, t: now });
      const { vy } = velocity(g);
      if (e.clientY - g.y0 > tune.cellPx() * 1.2 && vy > tune.flick() * 0.55) sink.tap("hardDrop");
    }
  };
  const onUp = (e: PointerEvent) => end(e, false);
  const onCancel = (e: PointerEvent) => end(e, true);
  const noMenu = (e: Event) => e.preventDefault();

  el.addEventListener("pointerdown", onDown);
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onCancel);
  el.addEventListener("contextmenu", noMenu);
  return () => {
    el.removeEventListener("pointerdown", onDown);
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", onUp);
    el.removeEventListener("pointercancel", onCancel);
    el.removeEventListener("contextmenu", noMenu);
    for (const g of gs.values()) if (g.soft) sink.up("softDrop");
    gs.clear();
  };
}
