// Build a clean, replayable input stream from a list of final placements.
// Used when a game involved undo / coach retries (raw inputs would not replay).
// Closed-loop: after every key we re-plan from the engine's real state, so gravity can't derail it.
import { Engine, GameKey, GameOptions, RecordedEvent } from "./engine";
import { Action, cellsKey, findPath } from "./finesse";
import { PieceType } from "./pieces";
import { structuredCloneOpts, toRecorded } from "./replay";

export interface PlacementSpec {
  type: PieceType;
  key: string; // cellsKey
  held: boolean;
  lockTime: number;
}

const KEYMAP: Record<Action, GameKey> = {
  L: "moveLeft",
  R: "moveRight",
  DL: "moveLeft",
  DR: "moveRight",
  CW: "rotateCW",
  CCW: "rotateCCW",
  "180": "rotate180",
  SD: "softDrop",
  D: "softDrop",
};

/**
 * `calm` mode is the fallback: zero gravity and a finite soft drop, so the planner can also
 * step the piece down one row at a time (reaches tucks done with a partial soft drop).
 */
export function synthesize(
  baseOpts: GameOptions,
  specs: PlacementSpec[],
  calm = false
): { events: RecordedEvent[]; engine: Engine } | null {
  const opts = structuredCloneOpts(baseOpts);
  opts.handling = { ...opts.handling, arr: 0, sdf: calm ? 10 : 41, dcd: 0, cancel: false };
  if (calm) {
    opts.gravity = 0;
    opts.lockDelay = 100000;
    opts.lockResets = 100000;
  }
  const das = opts.handling.das;
  const e = new Engine(opts);
  e.emitFx = false;
  e.computeFinesse = false;
  const events: RecordedEvent[] = [];
  let t = 0;
  const emit = (type: "keydown" | "keyup", key: GameKey) => {
    const r = toRecorded(Math.max(t, e.time), type, key);
    events.push(r);
    const tt = r.frame + r.data.subframe;
    e.input(type, key, Math.max(tt, e.time));
    t = Math.max(t, tt);
  };
  for (const sp of specs) {
    if (e.s.over || !e.s.piece) return null;
    const before = e.placements.length;
    // pacing: idle while it's safe (piece far from landing, gravity slow)
    const g = e.currentGravity();
    if (g < 0.1) {
      const dist = e.dropDistance();
      const safeIdle = dist > 1 ? (dist - 1.5) / Math.max(g, 1e-6) : 0;
      const want = sp.lockTime - 6;
      if (want > t) t = Math.min(want, t + safeIdle, t + 600);
    }
    t += 0.2;
    if (sp.held) {
      emit("keydown", "hold");
      t += 0.1;
      emit("keyup", "hold");
      t += 0.1;
    }
    if (!e.s.piece || e.s.piece.type !== sp.type) return null;
    let guard = 0;
    while (e.placements.length === before && e.s.piece && guard++ < 80) {
      const p = e.s.piece;
      const slow = e.currentGravity() * (das + 1) < 0.5;
      const path = findPath(e.s.board, p.type, { x: p.x, y: p.y, rot: p.rot }, sp.key, {
        allow180: opts.allow180,
        allowDas: slow,
        allowStep: calm,
      });
      if (!path) return null;
      if (path.length === 0) {
        emit("keydown", "hardDrop");
        t += 0.1;
        emit("keyup", "hardDrop");
        break;
      }
      const a = path[0];
      const key = KEYMAP[a];
      emit("keydown", key);
      if (calm && (a === "D" || a === "SD")) {
        // finite soft drop at 0.5 rows/frame: hold just long enough, leaving ~half a row of progress
        const rate = 0.05 * opts.handling.sdf;
        const rows = a === "D" ? 1 : e.dropDistance();
        t += Math.max(0.1, (rows - e.s.gravAcc) / rate + 0.5 / rate - 0.05);
      } else t += a === "DL" || a === "DR" ? das + 0.2 : 0.1;
      emit("keyup", key);
      t += 0.1;
    }
    t += 0.1;
    const placed = e.placements[e.placements.length - 1];
    if (e.placements.length !== before + 1 || !placed || cellsKey(placed.type, placed.x, placed.y, placed.rot) !== sp.key) return null;
  }
  return { events, engine: e };
}
