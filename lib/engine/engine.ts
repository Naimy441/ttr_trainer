// Deterministic, time-continuous Tetris engine modelled on TETR.IO rules.
// Time unit = frames (1/60 s). The same engine drives live play and replays,
// so a recorded input stream always reproduces the same game.

import {
  BOARD_H,
  BOARD_W,
  CELL,
  PieceType,
  SHAPES,
  VISIBLE_TOP,
  getKicks,
  spawnPos,
} from "./pieces";
import { RNG, nextBag } from "./rng";
import { cellsKey, findPath } from "./finesse";

export type GameKey =
  | "moveLeft"
  | "moveRight"
  | "softDrop"
  | "hardDrop"
  | "rotateCW"
  | "rotateCCW"
  | "rotate180"
  | "hold";

export const GAME_KEYS: GameKey[] = [
  "moveLeft",
  "moveRight",
  "softDrop",
  "hardDrop",
  "rotateCW",
  "rotateCCW",
  "rotate180",
  "hold",
];

export interface Handling {
  das: number;
  arr: number;
  sdf: number;
  dcd: number;
  cancel: boolean;
  safelock: boolean;
}

export type ModeId = "40l" | "blitz" | "zen";

export interface GameOptions {
  seed: number;
  mode: ModeId;
  objectiveLines: number; // 0 = none
  timeLimit: number; // frames, 0 = none
  gravity: number; // G (cells / frame)
  lockDelay: number; // frames
  lockResets: number;
  nextCount: number;
  allow180: boolean;
  handling: Handling;
  /** TETR.IO "no_szo": the very first piece is never S, Z or O. */
  noSzo?: boolean;
}

export const DEFAULT_HANDLING: Handling = { das: 7, arr: 0, sdf: 41, dcd: 0, cancel: false, safelock: false };

export function modeOptions(mode: ModeId, seed: number, handling: Handling): GameOptions {
  return {
    seed,
    mode,
    objectiveLines: mode === "40l" ? 40 : 0,
    timeLimit: mode === "blitz" ? 120 * 60 : 0,
    gravity: 0.02,
    lockDelay: 30,
    lockResets: 15,
    nextCount: 5,
    allow180: true,
    noSzo: true,
    handling: { ...handling },
  };
}

export interface ActivePiece {
  type: PieceType;
  x: number;
  y: number;
  rot: number;
}

export type SpinKind = "none" | "mini" | "full";

export interface Placement {
  index: number;
  type: PieceType;
  x: number;
  y: number;
  rot: number;
  cells: number[]; // board indices, sorted
  held: boolean;
  spawnTime: number;
  lockTime: number;
  inputs: number; // move + rotate keydowns while this piece was active
  softDropped: boolean;
  lines: number;
  spin: SpinKind;
  keys: GameKey[];
  optimal: number; // minimal inputs (-1 = needs soft drop / unknown)
  faults: number;
}

export interface Stats {
  pieces: number;
  lines: number;
  inputs: number;
  holds: number;
  score: number;
  singles: number;
  doubles: number;
  triples: number;
  quads: number;
  tspins: number;
  allClears: number;
  maxCombo: number;
  maxB2B: number;
  level: number;
  levelLines: number;
  attack: number;
  finesseFaults: number;
  perfectPieces: number;
}

export type FX =
  | { t: "move"; dir: number }
  | { t: "wall"; dir: number }
  | { t: "rotate"; spin: boolean }
  | { t: "rotateFail" }
  | { t: "hold" }
  | { t: "softdrop" }
  | { t: "harddrop"; cells: [number, number][]; dist: number; type: PieceType }
  | { t: "lock"; cells: [number, number][]; type: PieceType }
  | {
      t: "clear";
      rows: number[];
      rowCells: number[][];
      lines: number;
      spin: SpinKind;
      b2b: number;
      combo: number;
      pc: boolean;
    }
  | { t: "spawn" }
  | { t: "levelup"; level: number }
  | { t: "end"; reason: EndReason };

export type EndReason = "clear" | "topout" | "timeup";

interface DirState {
  held: boolean;
  das: number;
}

export interface EngineState {
  board: Uint8Array;
  queue: PieceType[];
  rngState: number;
  hold: PieceType | null;
  holdLocked: boolean;
  piece: ActivePiece | null;
  time: number;
  gravAcc: number;
  lockTimer: number;
  resets: number;
  lowestY: number;
  lastRotate: boolean;
  lastKick: number;
  left: DirState;
  right: DirState;
  lastDir: number;
  arrAcc: number;
  soft: boolean;
  stats: Stats;
  b2b: number;
  combo: number;
  over: EndReason | null;
  overTime: number;
  // per-piece tracking
  pieceStart: number;
  pieceInputs: number;
  pieceSoft: boolean;
  pieceHeld: boolean;
  pieceKeys: GameKey[];
  placementsLen: number;
}

export interface RecordedEvent {
  frame: number;
  type: "keydown" | "keyup";
  data: { key: GameKey; subframe: number; hoisted?: boolean };
}

const EPS = 1e-9;
const INF_SDF = 41;

function emptyStats(): Stats {
  return {
    pieces: 0,
    lines: 0,
    inputs: 0,
    holds: 0,
    score: 0,
    singles: 0,
    doubles: 0,
    triples: 0,
    quads: 0,
    tspins: 0,
    allClears: 0,
    maxCombo: 0,
    maxB2B: 0,
    level: 1,
    levelLines: 0,
    attack: 0,
    finesseFaults: 0,
    perfectPieces: 0,
  };
}

const ATTACK = [0, 0, 1, 2, 4];
const SPIN_ATTACK = [0, 2, 4, 6, 10];

export class Engine {
  opts: GameOptions;
  s: EngineState;
  placements: Placement[] = [];
  fx: FX[] = [];
  emitFx = true;
  computeFinesse = true;
  onLock: ((e: Engine) => void) | null = null;
  private rng: RNG;

  constructor(opts: GameOptions) {
    this.opts = opts;
    this.rng = new RNG(opts.seed);
    this.s = {
      board: new Uint8Array(BOARD_W * BOARD_H),
      queue: [],
      rngState: this.rng.state,
      hold: null,
      holdLocked: false,
      piece: null,
      time: 0,
      gravAcc: 0,
      lockTimer: 0,
      resets: 0,
      lowestY: 0,
      lastRotate: false,
      lastKick: 0,
      left: { held: false, das: 0 },
      right: { held: false, das: 0 },
      lastDir: 0,
      arrAcc: 0,
      soft: false,
      stats: emptyStats(),
      b2b: -1,
      combo: -1,
      over: null,
      overTime: 0,
      pieceStart: 0,
      pieceInputs: 0,
      pieceSoft: false,
      pieceHeld: false,
      pieceKeys: [],
      placementsLen: 0,
    };
    if (opts.noSzo) {
      const bag = nextBag(this.rng);
      // like TETR.IO: rotate S/Z/O to the back of the first bag until another piece leads
      while (bag[0] === "s" || bag[0] === "z" || bag[0] === "o") bag.push(bag.shift()!);
      this.s.queue.push(...bag);
    }
    this.fillQueue();
    this.spawn(this.s.queue.shift()!);
  }

  // ---------- snapshots (undo / seeking) ----------
  snapshot(): EngineState {
    const s = this.s;
    return {
      ...s,
      board: s.board.slice(),
      queue: s.queue.slice(),
      rngState: this.rng.state,
      piece: s.piece ? { ...s.piece } : null,
      left: { ...s.left },
      right: { ...s.right },
      stats: { ...s.stats },
      pieceKeys: s.pieceKeys.slice(),
      placementsLen: this.placements.length,
    };
  }

  restore(snap: EngineState, keepTime = false, keepInputs = false) {
    const time = this.s.time;
    const left = this.s.left,
      right = this.s.right,
      lastDir = this.s.lastDir,
      soft = this.s.soft;
    this.s = {
      ...snap,
      board: snap.board.slice(),
      queue: snap.queue.slice(),
      piece: snap.piece ? { ...snap.piece } : null,
      left: { ...snap.left },
      right: { ...snap.right },
      stats: { ...snap.stats },
      pieceKeys: snap.pieceKeys.slice(),
    };
    this.rng.state = snap.rngState;
    this.placements.length = Math.min(this.placements.length, snap.placementsLen);
    if (keepTime) {
      this.s.time = time;
      this.s.pieceStart = time;
      this.s.gravAcc = 0;
      this.s.lockTimer = 0;
    }
    if (keepInputs) {
      this.s.left = { ...left };
      this.s.right = { ...right };
      this.s.lastDir = lastDir;
      this.s.soft = soft;
    }
  }

  // ---------- queue ----------
  private fillQueue() {
    while (this.s.queue.length < 14) this.s.queue.push(...nextBag(this.rng));
    this.s.rngState = this.rng.state;
  }

  // ---------- collision ----------
  cellsOf(p: ActivePiece, x = p.x, y = p.y, rot = p.rot): [number, number][] {
    return SHAPES[p.type][rot].map(([dx, dy]) => [x + dx, y + dy] as [number, number]);
  }

  fits(type: PieceType, x: number, y: number, rot: number, board = this.s.board): boolean {
    for (const [dx, dy] of SHAPES[type][rot]) {
      const cx = x + dx,
        cy = y + dy;
      if (cx < 0 || cx >= BOARD_W || cy >= BOARD_H) return false;
      if (cy < 0) continue;
      if (board[cy * BOARD_W + cx]) return false;
    }
    return true;
  }

  dropDistance(p: ActivePiece | null = this.s.piece): number {
    if (!p) return 0;
    let d = 0;
    while (this.fits(p.type, p.x, p.y + d + 1, p.rot)) d++;
    return d;
  }

  private grounded(): boolean {
    const p = this.s.piece;
    return !!p && !this.fits(p.type, p.x, p.y + 1, p.rot);
  }

  // ---------- movement ----------
  private onMoved() {
    const s = this.s;
    if (!s.piece) return;
    if (this.grounded()) {
      if (s.resets < this.opts.lockResets) {
        s.lockTimer = 0;
        s.resets++;
      }
    }
  }

  private shift(dir: number): boolean {
    const p = this.s.piece;
    if (!p) return false;
    if (this.fits(p.type, p.x + dir, p.y, p.rot)) {
      p.x += dir;
      this.s.lastRotate = false;
      this.onMoved();
      this.push({ t: "move", dir });
      return true;
    }
    return false;
  }

  private shiftToWall(dir: number) {
    let moved = false;
    while (this.shift(dir)) moved = true;
    if (moved) this.push({ t: "wall", dir });
    return moved;
  }

  private sonicDrop() {
    const p = this.s.piece;
    if (!p) return;
    const d = this.dropDistance();
    if (d > 0) {
      p.y += d;
      this.s.lastRotate = false;
      this.s.stats.score += d; // 1 pt / softdropped cell
      this.s.pieceSoft = true;
      this.newLowest();
      this.push({ t: "softdrop" });
    }
  }

  private newLowest() {
    const p = this.s.piece!;
    if (p.y > this.s.lowestY) {
      this.s.lowestY = p.y;
      this.s.resets = 0;
      this.s.lockTimer = 0;
    }
  }

  private rotate(dir: 1 | -1 | 2) {
    const s = this.s;
    const p = s.piece;
    if (!p) return;
    if (dir === 2 && !this.opts.allow180) return;
    const to = (p.rot + (dir === 2 ? 2 : dir) + 4) % 4;
    const kicks = getKicks(p.type, p.rot, to);
    for (let i = 0; i < kicks.length; i++) {
      const [kx, ky] = kicks[i];
      if (this.fits(p.type, p.x + kx, p.y + ky, to)) {
        p.x += kx;
        p.y += ky;
        p.rot = to;
        s.lastRotate = true;
        s.lastKick = dir === 2 ? -1 : i;
        this.onMoved();
        if (p.y > s.lowestY) this.newLowest();
        const spin = p.type === "t" && this.tspinCheck() !== "none";
        this.push({ t: "rotate", spin });
        return;
      }
    }
    this.push({ t: "rotateFail" });
  }

  private tspinCheck(): SpinKind {
    const s = this.s;
    const p = s.piece;
    if (!p || p.type !== "t" || !s.lastRotate) return "none";
    const filled = (x: number, y: number) =>
      x < 0 || x >= BOARD_W || y >= BOARD_H || (y >= 0 && s.board[y * BOARD_W + x] !== 0);
    const c = [
      filled(p.x, p.y), // TL
      filled(p.x + 2, p.y), // TR
      filled(p.x + 2, p.y + 2), // BR
      filled(p.x, p.y + 2), // BL
    ];
    const count = c.filter(Boolean).length;
    if (count < 3) return "none";
    const front = [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 0],
    ][p.rot];
    if ((c[front[0]] && c[front[1]]) || s.lastKick === 4) return "full";
    return "mini";
  }

  // ---------- DAS ----------
  private activeDir(): number {
    return this.s.lastDir;
  }

  private dirState(d: number): DirState {
    return d < 0 ? this.s.left : this.s.right;
  }

  private autoShift() {
    const d = this.activeDir();
    if (!d || !this.s.piece) return;
    const st = this.dirState(d);
    if (st.das + EPS >= this.opts.handling.das && this.opts.handling.arr === 0) this.shiftToWall(d);
  }

  private cutDas() {
    const h = this.opts.handling;
    if (h.dcd <= 0) return;
    for (const st of [this.s.left, this.s.right]) if (st.held && st.das > h.das - h.dcd) st.das = Math.max(0, h.das - h.dcd);
  }

  private softTick() {
    if (this.s.soft && this.opts.handling.sdf >= INF_SDF) this.sonicDrop();
  }

  private gravityRate(): number {
    const g = this.currentGravity();
    if (this.s.soft) {
      const sdf = this.opts.handling.sdf;
      if (sdf >= INF_SDF) return Infinity;
      return Math.max(g, 0.05) * sdf;
    }
    return g;
  }

  currentGravity(): number {
    if (this.opts.mode === "blitz") {
      return Math.min(20, this.opts.gravity * Math.pow(1.35, this.s.stats.level - 1));
    }
    return this.opts.gravity;
  }

  // ---------- spawning / locking ----------
  private spawn(type: PieceType) {
    const s = this.s;
    const sp = spawnPos(type);
    let y = sp.y;
    if (!this.fits(type, sp.x, y, 0)) {
      y -= 1;
      if (!this.fits(type, sp.x, y, 0)) {
        s.piece = { type, x: sp.x, y: sp.y, rot: 0 };
        this.end("topout");
        return;
      }
    }
    s.piece = { type, x: sp.x, y, rot: 0 };
    s.gravAcc = 0;
    s.lockTimer = 0;
    s.resets = 0;
    s.lowestY = y;
    s.lastRotate = false;
    s.lastKick = 0;
    this.push({ t: "spawn" });
    this.cutDas();
    this.autoShift();
    this.softTick();
  }

  /**
   * Puts the active piece back at its spawn spot (used after undo / resets). Snapshots are taken
   * right after a spawn, so they can hold a piece that DAS already carried to the wall. Keys still
   * held from before must be pressed again rather than shifting the restored piece.
   */
  resetActive() {
    const s = this.s;
    const p = s.piece;
    if (!p) return;
    const sp = spawnPos(p.type);
    const y = this.fits(p.type, sp.x, sp.y, 0) ? sp.y : sp.y - 1;
    s.piece = { type: p.type, x: sp.x, y, rot: 0 };
    s.gravAcc = 0;
    s.lockTimer = 0;
    s.resets = 0;
    s.lowestY = y;
    s.lastRotate = false;
    s.lastKick = 0;
    s.left = { held: false, das: 0 };
    s.right = { held: false, das: 0 };
    s.lastDir = 0;
    s.arrAcc = 0;
    s.soft = false;
    s.pieceInputs = 0;
    s.pieceKeys = [];
    s.pieceSoft = false;
  }

  private startPieceTracking() {
    const s = this.s;
    s.pieceStart = s.time;
    s.pieceInputs = 0;
    s.pieceSoft = false;
    s.pieceHeld = false;
    s.pieceKeys = [];
  }

  private doHold() {
    const s = this.s;
    if (s.holdLocked || !s.piece) return;
    const cur = s.piece.type;
    s.holdLocked = true;
    s.pieceHeld = true;
    s.stats.holds++;
    this.push({ t: "hold" });
    if (s.hold) {
      const h = s.hold;
      s.hold = cur;
      this.spawn(h);
    } else {
      s.hold = cur;
      this.spawn(s.queue.shift()!);
      this.fillQueue();
    }
  }

  private hardDrop() {
    const s = this.s;
    const p = s.piece;
    if (!p) return;
    const d = this.dropDistance();
    const before = this.cellsOf(p);
    p.y += d;
    if (d > 0) s.lastRotate = false;
    s.stats.score += d * 2;
    this.push({ t: "harddrop", cells: before, dist: d, type: p.type });
    this.lock(true);
  }

  private lock(hard = false) {
    const s = this.s;
    const p = s.piece!;
    const spin = this.tspinCheck();
    const cells = this.cellsOf(p);
    let optimal = -1,
      faults = 0;
    if (this.computeFinesse && !s.pieceSoft) {
      // Like TETR.IO, 180 rotations are optional: CW+CW is never penalised.
      const path = findPath(s.board, p.type, null, cellsKey(p.type, p.x, p.y, p.rot), {
        allow180: false,
        allowSoft: false,
      });
      if (path) {
        optimal = path.length;
        faults = Math.max(0, s.pieceInputs - optimal);
      }
    }
    if (faults > 0) s.stats.finesseFaults += faults;
    else s.stats.perfectPieces++;
    let allAbove = true;
    for (const [x, y] of cells) {
      if (y >= 0) s.board[y * BOARD_W + x] = CELL[p.type];
      if (y >= VISIBLE_TOP) allAbove = false;
    }
    void allAbove; // lock-out disabled (TETR.IO "nolockout")
    if (!hard) this.push({ t: "lock", cells, type: p.type });
    else this.push({ t: "lock", cells, type: p.type });

    // clear lines
    const rows: number[] = [];
    const rowCells: number[][] = [];
    for (let y = 0; y < BOARD_H; y++) {
      let full = true;
      for (let x = 0; x < BOARD_W; x++)
        if (!s.board[y * BOARD_W + x]) {
          full = false;
          break;
        }
      if (full) {
        rows.push(y);
        rowCells.push(Array.from(s.board.subarray(y * BOARD_W, y * BOARD_W + BOARD_W)));
      }
    }
    if (rows.length) {
      const nb = new Uint8Array(BOARD_W * BOARD_H);
      let dst = BOARD_H - 1;
      for (let y = BOARD_H - 1; y >= 0; y--) {
        if (rows.includes(y)) continue;
        nb.set(s.board.subarray(y * BOARD_W, y * BOARD_W + BOARD_W), dst * BOARD_W);
        dst--;
      }
      s.board = nb;
    }

    const lines = rows.length;
    const st = s.stats;
    const level = st.level;
    let pc = false;
    if (lines > 0) {
      s.combo++;
      const difficult = lines >= 4 || spin !== "none";
      if (difficult) s.b2b++;
      else s.b2b = -1;
      let base = 0;
      if (spin === "full") base = [400, 800, 1200, 1600, 2600][lines];
      else if (spin === "mini") base = [100, 200, 400, 800, 1200][lines];
      else base = [0, 100, 300, 500, 800, 1200][lines] ?? 2000;
      if (difficult && s.b2b > 0) base *= 1.5;
      st.score += Math.round(base * level) + (s.combo > 0 ? 50 * s.combo * level : 0);
      st.lines += lines;
      if (spin === "none") {
        if (lines === 1) st.singles++;
        else if (lines === 2) st.doubles++;
        else if (lines === 3) st.triples++;
        else st.quads++;
      } else st.tspins++;
      pc = s.board.every((v) => v === 0);
      if (pc) {
        st.allClears++;
        st.score += 3500 * level;
      }
      st.attack +=
        (spin === "full" ? SPIN_ATTACK[lines] : spin === "mini" ? Math.max(0, lines - 1) : ATTACK[Math.min(lines, 4)]) +
        (difficult && s.b2b > 0 ? 1 : 0) +
        (pc ? 10 : 0);
      st.maxCombo = Math.max(st.maxCombo, s.combo);
      st.maxB2B = Math.max(st.maxB2B, s.b2b);
      this.push({ t: "clear", rows, rowCells, lines, spin, b2b: s.b2b, combo: s.combo, pc });
      if (this.opts.mode === "blitz") {
        st.levelLines += lines;
        let need = 3 + st.level;
        while (st.levelLines >= need) {
          st.levelLines -= need;
          st.level++;
          need = 3 + st.level;
          this.push({ t: "levelup", level: st.level });
        }
      }
    } else {
      s.combo = -1;
      if (spin !== "none") {
        st.score += (spin === "full" ? 400 : 100) * level;
        st.tspins++;
      }
    }
    const globalIndex = st.pieces;
    st.pieces++;

    const sorted = cells
      .map(([x, y]) => y * BOARD_W + x)
      .sort((a, b) => a - b);
    this.placements.push({
      index: globalIndex,
      type: p.type,
      x: p.x,
      y: p.y,
      rot: p.rot,
      cells: sorted,
      held: s.pieceHeld,
      spawnTime: s.pieceStart,
      lockTime: s.time,
      inputs: s.pieceInputs,
      softDropped: s.pieceSoft,
      lines,
      spin,
      keys: s.pieceKeys.slice(),
      optimal,
      faults,
    });

    s.piece = null;
    s.holdLocked = false;
    this.startPieceTracking();

    if (this.opts.objectiveLines && st.lines >= this.opts.objectiveLines) {
      this.end("clear");
      this.onLock?.(this);
      return;
    }
    this.spawn(s.queue.shift()!);
    this.fillQueue();
    this.onLock?.(this);
  }

  private end(reason: EndReason) {
    if (this.s.over) return;
    this.s.over = reason;
    this.s.overTime = this.s.time;
    this.push({ t: "end", reason });
  }

  private push(f: FX) {
    if (this.emitFx) this.fx.push(f);
  }

  // ---------- time ----------
  advanceTo(T: number) {
    const s = this.s;
    const h = this.opts.handling;
    let guard = 0;
    while (!s.over && s.time < T - EPS) {
      if (++guard > 100000) break;
      if (this.opts.timeLimit && s.time >= this.opts.timeLimit - EPS) {
        s.time = this.opts.timeLimit;
        this.end("timeup");
        break;
      }
      const limit = this.opts.timeLimit ? Math.min(T, this.opts.timeLimit) : T;
      let step = limit - s.time;
      const p = s.piece;
      if (!p) {
        s.time = limit;
        break;
      }
      const d = this.activeDir();
      const st = d ? this.dirState(d) : null;
      const charging = st && st.held && st.das < h.das - EPS;
      const charged = st && st.held && !charging;
      if (charging) step = Math.min(step, h.das - st!.das);
      if (charged && h.arr > 0) step = Math.min(step, Math.max(0, h.arr - s.arrAcc));
      const grounded = this.grounded();
      const rate = this.gravityRate();
      if (!grounded) {
        if (rate === Infinity) step = 0;
        else if (rate > 0) step = Math.min(step, Math.max(0, (1 - s.gravAcc) / rate));
      } else {
        step = Math.min(step, Math.max(0, this.opts.lockDelay - s.lockTimer));
      }

      // integrate
      s.time += step;
      for (const ds of [s.left, s.right]) {
        if (ds.held && ds === st) ds.das = Math.min(h.das, ds.das + step);
      }
      if (charged && h.arr > 0) s.arrAcc += step;
      if (!grounded) s.gravAcc += rate === Infinity ? 1 : rate * step;
      else s.lockTimer += step;

      // resolve
      if (charging && st!.das >= h.das - EPS) {
        st!.das = h.das;
        s.arrAcc = 0;
        if (h.arr === 0) this.shiftToWall(d);
        else this.shift(d);
      } else if (charged && h.arr > 0 && s.arrAcc >= h.arr - EPS) {
        s.arrAcc = 0;
        this.shift(d);
      }
      if (!grounded && s.gravAcc >= 1 - EPS) {
        if (rate === Infinity || rate >= 20) {
          this.sonicDrop();
          s.gravAcc = 0;
        } else {
          while (s.gravAcc >= 1 - EPS && !this.grounded()) {
            p.y++;
            s.lastRotate = false;
            s.gravAcc -= 1;
            if (s.soft) {
              s.stats.score += 1;
              s.pieceSoft = true;
            }
            this.newLowest();
          }
          if (this.grounded()) s.gravAcc = 0;
        }
      }
      if (this.grounded() && s.lockTimer >= this.opts.lockDelay - EPS) {
        this.lock(false);
      }
    }
    if (!s.over && s.time < T) s.time = T;
  }

  /** Apply one input at time `t` (frames since start). */
  input(type: "keydown" | "keyup", key: GameKey, t: number, hoisted = false) {
    this.advanceTo(t);
    const s = this.s;
    if (s.over) return;
    const h = this.opts.handling;
    if (type === "keydown") {
      if (key !== "softDrop" && key !== "hardDrop" && key !== "hold") {
        s.pieceInputs++;
      }
      s.stats.inputs++;
      s.pieceKeys.push(key);
    }
    switch (key) {
      case "moveLeft":
      case "moveRight": {
        const d = key === "moveLeft" ? -1 : 1;
        const st = this.dirState(d);
        const other = this.dirState(-d);
        if (type === "keydown") {
          st.held = true;
          st.das = hoisted ? Math.max(0, h.das - h.dcd) : 0;
          s.lastDir = d;
          s.arrAcc = 0;
          if (h.cancel) other.das = 0;
          this.shift(d);
          this.autoShift();
        } else {
          st.held = false;
          st.das = 0;
          if (s.lastDir === d) s.lastDir = other.held ? -d : 0;
          s.arrAcc = 0;
          this.autoShift();
        }
        break;
      }
      case "softDrop":
        s.soft = type === "keydown";
        if (s.soft) this.softTick();
        break;
      case "hardDrop":
        if (type === "keydown") this.hardDrop();
        break;
      case "rotateCW":
      case "rotateCCW":
      case "rotate180":
        if (type === "keydown") {
          this.rotate(key === "rotateCW" ? 1 : key === "rotateCCW" ? -1 : 2);
          this.cutDas();
          this.autoShift();
          this.softTick();
        }
        break;
      case "hold":
        if (type === "keydown") this.doHold();
        break;
    }
  }

  /** Coach helper: place `type` at the given final position (holding first if needed). */
  forcePlace(type: PieceType, x: number, y: number, rot: number, spin: boolean): boolean {
    const s = this.s;
    if (!s.piece || s.over) return false;
    if (s.piece.type !== type) {
      this.doHold();
      if (!s.piece || s.piece.type !== type) return false;
    }
    if (!this.fits(type, x, y, rot)) return false;
    s.piece.x = x;
    s.piece.y = y;
    s.piece.rot = rot;
    s.lastRotate = spin;
    s.lastKick = 0;
    this.hardDrop();
    return true;
  }

  /** Ghost Y for the current piece. */
  ghostY(): number {
    const p = this.s.piece;
    return p ? p.y + this.dropDistance() : 0;
  }

  get time() {
    return this.s.time;
  }
}
