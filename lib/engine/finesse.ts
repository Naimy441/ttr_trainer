// Shortest-input path search (used for finesse, coach hints and replay synthesis).
import { BOARD_H, BOARD_W, PieceType, SHAPES, getKicks, spawnPos } from "./pieces";

export type Action = "L" | "R" | "DL" | "DR" | "CW" | "CCW" | "180" | "SD" | "D";

export function fitsOn(board: Uint8Array, type: PieceType, x: number, y: number, rot: number): boolean {
  for (const [dx, dy] of SHAPES[type][rot]) {
    const cx = x + dx,
      cy = y + dy;
    if (cx < 0 || cx >= BOARD_W || cy >= BOARD_H) return false;
    if (cy >= 0 && board[cy * BOARD_W + cx]) return false;
  }
  return true;
}

export function cellsKey(type: PieceType, x: number, y: number, rot: number): string {
  return SHAPES[type][rot]
    .map(([dx, dy]) => (y + dy) * BOARD_W + (x + dx))
    .sort((a, b) => a - b)
    .join(",");
}

interface S {
  x: number;
  y: number;
  rot: number;
}

function step(board: Uint8Array, type: PieceType, s: S, a: Action, allow180: boolean): S | null {
  switch (a) {
    case "L":
    case "R": {
      const d = a === "L" ? -1 : 1;
      return fitsOn(board, type, s.x + d, s.y, s.rot) ? { ...s, x: s.x + d } : null;
    }
    case "DL":
    case "DR": {
      const d = a === "DL" ? -1 : 1;
      let x = s.x;
      while (fitsOn(board, type, x + d, s.y, s.rot)) x += d;
      return x === s.x ? null : { ...s, x };
    }
    case "D":
      return fitsOn(board, type, s.x, s.y + 1, s.rot) ? { ...s, y: s.y + 1 } : null;
    case "SD": {
      let y = s.y;
      while (fitsOn(board, type, s.x, y + 1, s.rot)) y++;
      return y === s.y ? null : { ...s, y };
    }
    default: {
      if (a === "180" && !allow180) return null;
      const to = (s.rot + (a === "CW" ? 1 : a === "CCW" ? 3 : 2)) % 4;
      for (const [kx, ky] of getKicks(type, s.rot, to)) {
        if (fitsOn(board, type, s.x + kx, s.y + ky, to)) return { x: s.x + kx, y: s.y + ky, rot: to };
      }
      return null;
    }
  }
}

const ACTIONS_NO_SD: Action[] = ["L", "R", "DL", "DR", "CW", "CCW", "180"];
const ACTIONS: Action[] = [...ACTIONS_NO_SD, "SD"];

/**
 * Minimal key sequence that lands `type` exactly on `targetKey` (a cellsKey) via hard drop.
 * Returns null if unreachable.
 */
export function findPath(
  board: Uint8Array,
  type: PieceType,
  start: S | null,
  targetKey: string,
  opts: { allow180?: boolean; allowSoft?: boolean; allowDas?: boolean; allowStep?: boolean } = {}
): Action[] | null {
  const allow180 = opts.allow180 ?? true;
  let acts = opts.allowSoft === false ? ACTIONS_NO_SD : ACTIONS;
  if (opts.allowDas === false) acts = acts.filter((a) => a !== "DL" && a !== "DR");
  if (opts.allowStep) acts = [...acts, "D"];
  const st = start ?? { ...spawnPos(type), rot: 0 };
  const enc = (s: S) => (s.rot * 64 + (s.y + 8)) * 32 + (s.x + 8);
  const prev = new Map<number, [number, Action] | null>();
  const states = new Map<number, S>();
  const k0 = enc(st);
  prev.set(k0, null);
  states.set(k0, st);
  const q: number[] = [k0];
  const landsOn = (s: S) => {
    let y = s.y;
    while (fitsOn(board, type, s.x, y + 1, s.rot)) y++;
    return cellsKey(type, s.x, y, s.rot) === targetKey;
  };
  for (let qi = 0; qi < q.length; qi++) {
    const k = q[qi];
    const s = states.get(k)!;
    if (landsOn(s)) {
      const path: Action[] = [];
      let cur: number | undefined = k;
      while (cur !== undefined) {
        const pv = prev.get(cur);
        if (!pv) break;
        path.push(pv[1]);
        cur = pv[0];
      }
      return path.reverse();
    }
    if (q.length > 6000) break;
    for (const a of acts) {
      const n = step(board, type, s, a, allow180);
      if (!n) continue;
      const nk = enc(n);
      if (prev.has(nk)) continue;
      prev.set(nk, [k, a]);
      states.set(nk, n);
      q.push(nk);
    }
  }
  return null;
}

export const ACTION_LABEL: Record<Action, string> = {
  L: "←",
  R: "→",
  DL: "⇤",
  DR: "⇥",
  CW: "↻",
  CCW: "↺",
  "180": "⟲180",
  SD: "⤓",
  D: "↓",
};
