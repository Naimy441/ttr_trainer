// Deterministic "engine" pass for post-game review.
// For every piece it enumerates every reachable placement (current piece and hold piece), scores them with a
// style-aware stacking evaluator plus a one-piece lookahead, and rates what was actually played by how much
// value it gave up. Claude then explains these numbers; it never has to invent geometry itself.

import type { EngineState, ModeId, Placement, SpinKind } from "../engine/engine";
import { BOARD_H, BOARD_W, PieceType, SHAPES, getKicks, spawnPos } from "../engine/pieces";
import type { Analysis, ParsedReplay } from "../engine/replay";
import type { Candidate, Cell, EngineMove, Rating, StyleInfo } from "./types";

const N = BOARD_W * BOARD_H;

// ---------------------------------------------------------------- geometry
function fits(b: Uint8Array, t: PieceType, x: number, y: number, r: number): boolean {
  for (const [dx, dy] of SHAPES[t][r]) {
    const cx = x + dx,
      cy = y + dy;
    if (cx < 0 || cx >= BOARD_W || cy >= BOARD_H) return false;
    if (cy >= 0 && b[cy * BOARD_W + cx]) return false;
  }
  return true;
}

function cellsOf(t: PieceType, x: number, y: number, r: number): Cell[] {
  return SHAPES[t][r].map(([dx, dy]) => [x + dx, y + dy] as Cell);
}

function keyOf(cells: Cell[]): string {
  return cells
    .map(([x, y]) => y * BOARD_W + x)
    .sort((a, b) => a - b)
    .join(",");
}

function tspin(b: Uint8Array, x: number, y: number, r: number, kick: number): SpinKind {
  const filled = (cx: number, cy: number) => cx < 0 || cx >= BOARD_W || cy >= BOARD_H || (cy >= 0 && b[cy * BOARD_W + cx] !== 0);
  const c = [filled(x, y), filled(x + 2, y), filled(x + 2, y + 2), filled(x, y + 2)];
  if (c.filter(Boolean).length < 3) return "none";
  const f = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
  ][r];
  return (c[f[0]] && c[f[1]]) || kick === 4 ? "full" : "mini";
}

interface Landing {
  type: PieceType;
  x: number;
  y: number;
  rot: number;
  cells: Cell[];
  key: string;
  spin: SpinKind;
  soft: boolean;
  inputs: number;
}

/** BFS over every reachable state from spawn; returns each distinct resting placement with its cheapest key cost. */
function enumerate(b: Uint8Array, t: PieceType, allow180: boolean): Landing[] {
  const sp = spawnPos(t);
  let sy = sp.y;
  if (!fits(b, t, sp.x, sy, 0)) {
    sy -= 1;
    if (!fits(b, t, sp.x, sy, 0)) return [];
  }
  // state = x, y, rot, lastRotate(0/1), kick
  type S = { x: number; y: number; r: number; rotd: boolean; kick: number; cost: number; soft: boolean };
  const enc = (s: S) => ((((s.r * 64 + (s.y + 8)) * 32 + (s.x + 8)) * 2 + (s.rotd ? 1 : 0)) * 8 + (s.kick + 1));
  const seen = new Set<number>();
  const q: S[] = [{ x: sp.x, y: sy, r: 0, rotd: false, kick: 0, cost: 0, soft: false }];
  seen.add(enc(q[0]));
  const out = new Map<string, Landing>();
  const drop = (s: S) => {
    let y = s.y;
    while (fits(b, t, s.x, y + 1, s.r)) y++;
    return y;
  };
  for (let qi = 0; qi < q.length && qi < 20000; qi++) {
    const s = q[qi];
    const gy = drop(s);
    const resting = gy === s.y;
    const spin: SpinKind = t === "t" && resting && s.rotd ? tspin(b, s.x, s.y, s.r, s.kick) : "none";
    const cells = cellsOf(t, s.x, gy, s.r);
    const k = keyOf(cells) + "|" + spin;
    if (!out.has(k)) out.set(k, { type: t, x: s.x, y: gy, rot: s.r, cells, key: k, spin, soft: s.soft, inputs: s.cost });
    const push = (n: S) => {
      const e = enc(n);
      if (seen.has(e)) return;
      seen.add(e);
      q.push(n);
    };
    // shifts (single tap and DAS to wall)
    for (const d of [-1, 1]) {
      if (fits(b, t, s.x + d, s.y, s.r)) {
        push({ ...s, x: s.x + d, rotd: false, kick: 0, cost: s.cost + 1 });
        let x = s.x + d;
        while (fits(b, t, x + d, s.y, s.r)) x += d;
        if (x !== s.x + d) push({ ...s, x, rotd: false, kick: 0, cost: s.cost + 1 });
      }
    }
    // rotations
    for (const dir of allow180 ? [1, 3, 2] : [1, 3]) {
      const to = (s.r + dir) % 4;
      const kicks = getKicks(t, s.r, to);
      for (let i = 0; i < kicks.length; i++) {
        const [kx, ky] = kicks[i];
        if (fits(b, t, s.x + kx, s.y + ky, to)) {
          push({ x: s.x + kx, y: s.y + ky, r: to, rotd: true, kick: dir === 2 ? -1 : i, cost: s.cost + 1, soft: s.soft });
          break;
        }
      }
    }
    // soft drop to floor
    if (!resting) push({ ...s, y: gy, rotd: false, kick: 0, soft: true });
  }
  return [...out.values()];
}

/** Hard-drop-only placements: cheap enumeration used for the lookahead ply. */
function drops(b: Uint8Array, t: PieceType): Cell[][] {
  const res: Cell[][] = [];
  const seen = new Set<string>();
  for (let r = 0; r < 4; r++) {
    for (let x = -2; x < BOARD_W; x++) {
      let y = 16;
      if (!fits(b, t, x, y, r)) continue;
      while (fits(b, t, x, y + 1, r)) y++;
      const c = cellsOf(t, x, y, r);
      const k = keyOf(c);
      if (seen.has(k)) continue;
      seen.add(k);
      res.push(c);
    }
  }
  return res;
}

function place(b: Uint8Array, cells: Cell[]): { board: Uint8Array; lines: number; pc: boolean } {
  const nb = b.slice();
  for (const [x, y] of cells) if (y >= 0) nb[y * BOARD_W + x] = 9;
  const full: number[] = [];
  for (let y = 0; y < BOARD_H; y++) {
    let f = true;
    for (let x = 0; x < BOARD_W; x++)
      if (!nb[y * BOARD_W + x]) {
        f = false;
        break;
      }
    if (f) full.push(y);
  }
  if (!full.length) return { board: nb, lines: 0, pc: false };
  const out = new Uint8Array(N);
  let dst = BOARD_H - 1;
  for (let y = BOARD_H - 1; y >= 0; y--) {
    if (full.includes(y)) continue;
    out.set(nb.subarray(y * BOARD_W, y * BOARD_W + BOARD_W), dst * BOARD_W);
    dst--;
  }
  return { board: out, lines: full.length, pc: out.every((v) => v === 0) };
}

// ---------------------------------------------------------------- evaluation
export function heights(b: Uint8Array): number[] {
  const h = new Array(BOARD_W).fill(0);
  for (let x = 0; x < BOARD_W; x++)
    for (let y = 0; y < BOARD_H; y++)
      if (b[y * BOARD_W + x]) {
        h[x] = BOARD_H - y;
        break;
      }
  return h;
}

export function holeCells(b: Uint8Array): Cell[] {
  const out: Cell[] = [];
  for (let x = 0; x < BOARD_W; x++) {
    let roof = false;
    for (let y = 0; y < BOARD_H; y++) {
      if (b[y * BOARD_W + x]) roof = true;
      else if (roof) out.push([x, y]);
    }
  }
  return out;
}

/** Column that currently looks like a well (unique lowest column with walls ≥2 on both sides), or -1. */
export function wellOf(b: Uint8Array): number {
  const h = heights(b);
  let best = -1,
    bestD = 1;
  for (let x = 0; x < BOARD_W; x++) {
    const l = x > 0 ? h[x - 1] : 99,
      r = x < BOARD_W - 1 ? h[x + 1] : 99;
    const d = Math.min(l, r) - h[x];
    if (d > bestD) {
      bestD = d;
      best = x;
    }
  }
  return best;
}

interface EvalCtx {
  well: number;
  mode: ModeId;
}

function evalBoard(b: Uint8Array, ctx: EvalCtx): number {
  const h = heights(b);
  let holes = 0,
    covered = 0;
  const holeRows = new Set<number>();
  for (let x = 0; x < BOARD_W; x++) {
    let above = 0;
    for (let y = BOARD_H - h[x]; y < BOARD_H; y++) {
      if (b[y * BOARD_W + x]) above++;
      else {
        holes++;
        holeRows.add(y);
        covered += Math.min(4, above);
      }
    }
  }
  const w = ctx.well;
  let bump = 0,
    cliff = 0;
  for (let x = 0; x < BOARD_W - 1; x++) {
    if (x === w || x + 1 === w) continue;
    const d = Math.abs(h[x] - h[x + 1]);
    bump += d;
    if (d > 2) cliff += (d - 2) * (d - 2);
  }
  if (w > 0 && w < BOARD_W - 1) {
    const d = Math.abs(h[w - 1] - h[w + 1]);
    bump += d * 0.5;
  }
  // columns that can only be filled by an I piece (other than the chosen well)
  let idep = 0,
    deps = 0;
  for (let x = 0; x < BOARD_W; x++) {
    if (x === w) continue;
    const l = x > 0 ? h[x - 1] : 99,
      r = x < BOARD_W - 1 ? h[x + 1] : 99;
    const d = Math.min(l, r) - h[x];
    if (d >= 3) {
      idep += d - 2;
      deps++;
    }
  }
  if (w < 0 && deps > 0) idep -= Math.min(idep, 2); // no fixed style: one open well is fine
  let wellBlock = 0;
  if (w >= 0) {
    let minOther = 99;
    for (let x = 0; x < BOARD_W; x++) if (x !== w) minOther = Math.min(minOther, h[x]);
    if (h[w] > minOther) wellBlock = h[w] - minOther;
  }
  const maxH = Math.max(...h);
  const avg = h.reduce((a, c) => a + c, 0) / BOARD_W;
  const danger = maxH > 12 ? (maxH - 12) * (maxH - 12) * 0.8 : 0;
  return -(holes * 6 + holeRows.size * 5 + covered * 0.9 + bump * 0.7 + cliff * 0.6 + idep * 3.2 + deps * 1.2 + wellBlock * 2 + danger + avg * 0.12);
}

function moveReward(lines: number, spin: SpinKind, soft: boolean, inputs: number, pc: boolean, mode: ModeId, maxHBefore: number): number {
  let r = 0;
  if (mode === "blitz") {
    if (spin === "full") r += [1, 6, 9, 12][lines] ?? 12;
    else if (spin === "mini") r += lines ? 1.5 : 0.3;
    else r += [0, -0.4, 0.5, 1.5, 6][lines] ?? 6;
  } else {
    // sprint: clearing is neutral, but burning lines low in the stack wastes nothing either; reward relief when tall
    if (lines) r += maxHBefore > 12 ? lines * 1.2 : lines >= 4 ? 0.4 : 0;
    if (spin !== "none" && lines === 0) r -= 0.5;
  }
  if (pc) r += mode === "blitz" ? 25 : 6;
  if (soft) r -= mode === "blitz" ? 0.4 : 1.3;
  r -= Math.max(0, inputs - 2) * (mode === "40l" ? 0.18 : 0.08);
  return r;
}

// ---------------------------------------------------------------- style
export function styleLabel(w: number): string {
  if (w < 0) return "no fixed well";
  return `${w}-${BOARD_W - 1 - w}`;
}

export function detectStyle(boards: Uint8Array[], placements: Placement[]): { style: StyleInfo; perPiece: number[] } {
  const raw = boards.map(wellOf);
  // vertical I clears are the strongest evidence of where the well is
  const iWell: number[] = placements.map((p) => {
    if (p.type !== "i" || p.lines < 2 || (p.rot !== 1 && p.rot !== 3)) return -1;
    return p.cells[0] % BOARD_W;
  });
  const perPiece: number[] = [];
  const W = 14;
  for (let i = 0; i < raw.length; i++) {
    const hist = new Array(BOARD_W).fill(0);
    let tot = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(raw.length - 1, i + 4); j++) {
      if (raw[j] >= 0) {
        hist[raw[j]] += 1;
        tot++;
      }
      if (iWell[j] >= 0) {
        hist[iWell[j]] += 3;
        tot += 3;
      }
    }
    let best = -1,
      bv = 0;
    for (let x = 0; x < BOARD_W; x++)
      if (hist[x] > bv) {
        bv = hist[x];
        best = x;
      }
    perPiece.push(tot >= 4 && bv / tot >= 0.45 ? best : -1);
  }
  const hist = new Array(BOARD_W).fill(0);
  for (const w of perPiece) if (w >= 0) hist[w]++;
  let well = -1,
    bv = 0;
  for (let x = 0; x < BOARD_W; x++)
    if (hist[x] > bv) {
      bv = hist[x];
      well = x;
    }
  const share = perPiece.length ? bv / perPiece.length : 0;
  if (share < 0.3) well = -1;
  const segments: StyleInfo["segments"] = [];
  for (let i = 0; i < perPiece.length; i++) {
    const w = perPiece[i];
    const last = segments[segments.length - 1];
    if (last && last.well === w) last.to = i;
    else segments.push({ from: i, to: i, well: w, label: styleLabel(w) });
  }
  // merge tiny blips
  const merged: StyleInfo["segments"] = [];
  for (const s of segments) {
    const last = merged[merged.length - 1];
    if (last && (s.to - s.from < 3 || last.well === s.well)) last.to = s.to;
    else merged.push({ ...s });
  }
  return { style: { well, label: styleLabel(well), share, segments: merged }, perPiece };
}

// ---------------------------------------------------------------- rating
export const THRESHOLDS = { best: 0.5, excellent: 2, good: 4.5, inaccuracy: 8, mistake: 16 };

export function rate(loss: number): Rating {
  if (loss <= THRESHOLDS.best) return "best";
  if (loss <= THRESHOLDS.excellent) return "excellent";
  if (loss <= THRESHOLDS.good) return "good";
  if (loss <= THRESHOLDS.inaccuracy) return "inaccuracy";
  if (loss <= THRESHOLDS.mistake) return "mistake";
  return "blunder";
}

/** Per-move accuracy. Small engine disagreements are free: world-class 40L players land around 97–99%. */
export function moveAccuracy(loss: number): number {
  return 100 * Math.exp(-Math.pow(Math.max(0, loss - 1.5), 1.2) / 25);
}

// ---------------------------------------------------------------- main
export interface EngineResult {
  moves: EngineMove[];
  style: StyleInfo;
  boards: Uint8Array[]; // board before each piece
  truncated: boolean;
}

export const MAX_REVIEW_PIECES = 500;

export function runEngine(rep: ParsedReplay, an: Analysis): EngineResult {
  const pl = an.placements;
  const count = Math.min(pl.length, MAX_REVIEW_PIECES);
  const snaps: EngineState[] = an.pieceSnaps;
  const mode = rep.mode;
  const allow180 = rep.opts.allow180;
  const boards: Uint8Array[] = [];
  for (let i = 0; i < count; i++) boards.push(snaps[i].board);
  const { style, perPiece } = detectStyle(boards, pl.slice(0, count));

  const moves: EngineMove[] = [];
  let linesTotal = 0;
  for (let i = 0; i < count; i++) {
    const p = pl[i];
    const s = snaps[i];
    const b = s.board;
    const cur = s.piece?.type ?? p.type;
    // the piece we'd get by holding
    const holdT: PieceType | null = s.hold ?? s.queue[0] ?? null;
    const ctx: EvalCtx = { well: perPiece[i], mode };
    const hBefore = heights(b);
    const maxHBefore = Math.max(...hBefore);
    const holesBefore = holeCells(b).length;

    // next active piece after each option (for lookahead)
    const nextIfPlay: PieceType[] = [s.queue[0], s.hold ?? s.queue[1]].filter(Boolean) as PieceType[];
    const nextIfHold: PieceType[] = s.hold ? [s.queue[0], cur] : [s.queue[1], cur];

    const opts: { l: Landing; hold: boolean }[] = [];
    for (const l of enumerate(b, cur, allow180)) opts.push({ l, hold: false });
    if (holdT && holdT !== cur) for (const l of enumerate(b, holdT, allow180)) opts.push({ l, hold: true });

    const playedKey = keyOf(p.cells.map((c) => [c % BOARD_W, Math.floor(c / BOARD_W)] as Cell));

    type Scored = { l: Landing; hold: boolean; one: number; two: number; after: Uint8Array; lines: number; pc: boolean };
    const scored: Scored[] = opts.map(({ l, hold }) => {
      const r = place(b, l.cells);
      const one = moveReward(r.lines, l.spin, l.soft, l.inputs, r.pc, mode, maxHBefore) + evalBoard(r.board, ctx);
      return { l, hold, one, two: one, after: r.board, lines: r.lines, pc: r.pc };
    });
    // played move might be unreachable in our search (e.g. exotic kick); add it from the replay
    let played = scored.find((c) => keyOf(c.l.cells) === playedKey && (p.type !== "t" || c.l.spin === p.spin));
    played ??= scored.find((c) => keyOf(c.l.cells) === playedKey);
    if (!played) {
      const cells = p.cells.map((c) => [c % BOARD_W, Math.floor(c / BOARD_W)] as Cell);
      const r = place(b, cells);
      const l: Landing = { type: p.type, x: p.x, y: p.y, rot: p.rot, cells, key: playedKey, spin: p.spin, soft: p.softDropped, inputs: p.inputs };
      const one = moveReward(r.lines, p.spin, p.softDropped, p.inputs, r.pc, mode, maxHBefore) + evalBoard(r.board, ctx);
      played = { l, hold: p.held, one, two: one, after: r.board, lines: r.lines, pc: r.pc };
      scored.push(played);
    }
    // 2-ply on the most promising options (and always the played one)
    scored.sort((a, b2) => b2.one - a.one);
    const deep = new Set(scored.slice(0, 12));
    deep.add(played);
    const endsGame = mode === "40l" && rep.opts.objectiveLines > 0;
    for (const c of deep) {
      const linesAfter = linesTotal + c.lines;
      if (endsGame && linesAfter >= rep.opts.objectiveLines) {
        c.two = c.one + 50; // finishing the sprint beats anything else
        continue;
      }
      const nexts = c.hold ? nextIfHold : nextIfPlay;
      let best = -Infinity;
      for (const nt of new Set(nexts)) {
        for (const cells of drops(c.after, nt)) {
          const r = place(c.after, cells);
          const v = moveReward(r.lines, "none", false, 2, r.pc, mode, 0) * 0.8 + evalBoard(r.board, ctx);
          if (v > best) best = v;
        }
      }
      if (best === -Infinity) best = -200; // top out
      c.two = moveReward(c.lines, c.l.spin, c.l.soft, c.l.inputs, c.pc, mode, maxHBefore) + best;
    }
    const ranked = [...deep].sort((a, b2) => b2.two - a.two);
    const bestV = ranked[0].two;
    const toCand = (c: Scored, id: string): Candidate => ({
      id,
      type: c.l.type,
      cells: c.l.cells,
      hold: c.hold,
      lines: c.lines,
      spin: c.l.spin,
      soft: c.l.soft,
      inputs: c.l.inputs,
      holes: holeCells(c.after).length,
      maxH: Math.max(...heights(c.after)),
      value: round(c.two),
      loss: round(Math.max(0, bestV - c.two)),
    });
    const playedC = toCand(played, "P");
    // "played" stats come from the replay for honesty
    playedC.inputs = p.inputs;
    playedC.soft = p.softDropped;
    const cands: Candidate[] = [];
    const letters = ["A", "B", "C"];
    for (const c of ranked) {
      if (cands.length >= 3) break;
      if (c === played || keyOf(c.l.cells) === playedKey) continue;
      // skip near-duplicates (same cells, different spin flag)
      if (cands.some((x) => keyOf(x.cells) === keyOf(c.l.cells))) continue;
      cands.push(toCand(c, letters[cands.length]));
    }
    const loss = playedC.loss;
    const beforeHoles = new Set(holeCells(b).map(([x, y]) => `${x},${y}`));
    // holes are compared on the pre-clear board so coordinates match what the player sees
    const preClear = b.slice();
    for (const [x, y] of played.l.cells) if (y >= 0) preClear[y * BOARD_W + x] = 9;
    const newHoles = played.lines ? [] : holeCells(preClear).filter(([x, y]) => !beforeHoles.has(`${x},${y}`));

    linesTotal += p.lines;
    moves.push({
      i,
      type: p.type,
      held: p.held,
      played: playedC,
      candidates: cands,
      rating: rate(loss),
      loss,
      newHoles,
      well: perPiece[i],
      maxH: maxHBefore,
      holesBefore,
      thinkMs: Math.round(((p.lockTime - (i ? pl[i - 1].lockTime : 0)) * 1000) / 60),
      inputs: p.inputs,
      optimal: p.optimal,
      faults: p.faults,
      softDropped: p.softDropped,
      lines: p.lines,
      spin: p.spin,
      linesTotal,
    });
  }
  return { moves, style, boards, truncated: pl.length > count };
}

function round(v: number) {
  return Math.round(v * 100) / 100;
}

// ---------------------------------------------------------------- look-ahead plan
export interface PlanStep {
  type: PieceType;
  cells: Cell[]; // in the coordinates of the board shown BEFORE the first move (line clears are undone)
  hold: boolean;
}

/**
 * After `first` is placed, greedily choose where the next `steps` pieces from the queue go (hold allowed),
 * each judged with the same evaluator plus a one-drop lookahead. Used to visualise the idea behind a move.
 */
export function planAfter(
  board: Uint8Array,
  state: { current: PieceType; hold: PieceType | null; queue: PieceType[] },
  first: { cells: Cell[]; hold: boolean },
  ctx0: { well: number; mode: ModeId; allow180: boolean },
  steps = 2
): PlanStep[] {
  const ctx: EvalCtx = { well: ctx0.well, mode: ctx0.mode };
  // piece flow after the first move
  let hold: PieceType | null;
  let queue: PieceType[];
  if (!first.hold) {
    hold = state.hold;
    queue = state.queue.slice();
  } else if (state.hold) {
    hold = state.current;
    queue = state.queue.slice();
  } else {
    hold = state.current;
    queue = state.queue.slice(1);
  }
  let active: PieceType | undefined = queue.shift();
  // rowMap[newRow] = row on the original (displayed) board
  let rowMap = Array.from({ length: BOARD_H }, (_, i) => i);
  const applyClear = (b: Uint8Array, cells: Cell[]) => {
    const r = place(b, cells);
    if (r.lines) {
      const nb = b.slice();
      for (const [x, y] of cells) if (y >= 0) nb[y * BOARD_W + x] = 9;
      const kept: number[] = [];
      for (let y = BOARD_H - 1; y >= 0; y--) {
        let full = true;
        for (let x = 0; x < BOARD_W; x++)
          if (!nb[y * BOARD_W + x]) {
            full = false;
            break;
          }
        if (!full) kept.push(y);
      }
      const next = new Array(BOARD_H).fill(0);
      for (let i = 0; i < BOARD_H; i++) {
        const newRow = BOARD_H - 1 - i;
        const oldRow = i < kept.length ? kept[i] : kept[kept.length - 1] - (i - kept.length + 1);
        next[newRow] = oldRow >= 0 ? rowMap[oldRow] : oldRow;
      }
      rowMap = next;
    }
    return r;
  };
  let b = applyClear(board, first.cells).board;
  const out: PlanStep[] = [];
  for (let s = 0; s < steps && active; s++) {
    const opts: { l: Landing; hold: boolean }[] = enumerate(b, active, ctx0.allow180).map((l) => ({ l, hold: false }));
    const alt = hold ?? queue[0];
    if (alt && alt !== active) for (const l of enumerate(b, alt, ctx0.allow180)) opts.push({ l, hold: true });
    if (!opts.length) break;
    const maxH = Math.max(...heights(b));
    let best: { l: Landing; hold: boolean; v: number } | null = null;
    for (const o of opts) {
      const r = place(b, o.l.cells);
      const one = moveReward(r.lines, o.l.spin, o.l.soft, o.l.inputs, r.pc, ctx.mode, maxH);
      // the piece after this one, for a one-drop lookahead
      const after = o.hold ? (hold ? queue[0] : queue[1]) : queue[0];
      let look = evalBoard(r.board, ctx);
      if (after) {
        look = -Infinity;
        for (const c of drops(r.board, after)) {
          const r2 = place(r.board, c);
          look = Math.max(look, moveReward(r2.lines, "none", false, 2, r2.pc, ctx.mode, 0) * 0.8 + evalBoard(r2.board, ctx));
        }
        if (look === -Infinity) look = -200;
      }
      const v = one + look;
      if (!best || v > best.v) best = { ...o, v };
    }
    if (!best) break;
    const shown = best.l.cells.map(([x, y]) => [x, y >= 0 ? rowMap[y] : y] as Cell);
    out.push({ type: best.l.type, cells: shown, hold: best.hold });
    b = applyClear(b, best.l.cells).board;
    // advance the piece flow
    if (!best.hold) active = queue.shift();
    else if (hold) {
      const h = hold;
      hold = active;
      void h;
      active = queue.shift();
    } else {
      hold = active;
      queue.shift();
      active = queue.shift();
    }
  }
  return out;
}
