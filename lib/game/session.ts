// Live play session: real-time clock, input recording, undo/redo, coach checking.
import { Engine, EngineState, GameKey, GameOptions, Placement, RecordedEvent } from "../engine/engine";
import { Action, cellsKey, findPath } from "../engine/finesse";
import { spawnPos } from "../engine/pieces";
import { Analysis, ParsedReplay, RealPieceInputs, applyRealInputs, buildTTR, structuredCloneOpts, toRecorded } from "../engine/replay";
import { PlacementSpec, synthesize } from "../engine/synth";

const FRAME_MS = 1000 / 60;

export interface LoadedReplay {
  ref: { kind: "library" | "game"; id: string; name: string };
  rep: ParsedReplay;
  analysis: Analysis;
}

export interface CoachState {
  expected: Placement[];
  startPiece: number;
  misses: Map<number, number>; // global piece index -> misses
  hinted: Set<number>;
  hintVisible: boolean;
  firstTry: number;
  judged: number;
  streak: number;
  bestStreak: number;
}

export interface FinesseMiss {
  type: Placement["type"];
  x: number;
  y: number;
  rot: number;
  cells: [number, number][];
  /** keys actually pressed for this piece (after its last hold) */
  pressed: string[];
  inputs: number;
  optimal: number;
  softDropped: boolean;
  /** minimal sequence without 180s (what the finesse count is measured against) */
  path: Action[];
  /** shorter sequence using 180, when one exists */
  path180: Action[] | null;
}

export type SessionEvent =
  | { t: "finesse"; miss: FinesseMiss }
  | { t: "wrong"; cells: [number, number][]; index: number }
  | { t: "right"; cells: [number, number][]; index: number }
  | { t: "undo" }
  | { t: "timeout"; index: number }
  | { t: "start" }
  | { t: "burst"; frames: number; pieces: number }
  | { t: "end" };

export interface BurstRun {
  /** Engine frames the burst took. */
  frames: number;
  /** Pieces placed during it. */
  pieces: number;
}

/**
 * Burst mode: the game waits, frozen, until a burst is started. A burst covers the active piece
 * and the visible queue, and ends (freezing the game again) once all of them are placed or held.
 */
export interface BurstState {
  waiting: boolean;
  /** Burst ends when this many pieces have been dealt (placed + held + active). */
  endDealt: number;
  /** Engine time (frames) when the current / last burst started. */
  startTime: number;
  /** Pieces placed when it started. */
  startPieces: number;
  /** Game state at the start of the current / last burst, for redoing it. */
  snap: EngineState | null;
  undoLen: number;
  /** The burst `snap` belongs to has finished (its run is the last entry of `runs`). */
  snapDone: boolean;
  runs: BurstRun[];
  redos: number;
}

export class LiveSession {
  engine: Engine;
  opts: GameOptions;
  recorded: RecordedEvent[] = [];
  phase: "countdown" | "playing" | "ended" = "countdown";
  startPerf = 0;
  countdownStart = 0;
  countdownMs: number;
  held = new Set<GameKey>();
  undoStack: EngineState[] = [];
  redoStack: { snap: EngineState; removed: Placement[] }[] = [];
  dirty = false;
  saved = false;
  coach: CoachState | null = null;
  source: LoadedReplay | null;
  events: SessionEvent[] = [];
  private judgedLocal = 0;
  prefix: PlacementSpec[] = [];
  undos = 0;
  paused = false;
  pauseAt = 0;
  startLines = 0;
  /** Finesse mode: placements made with extra inputs are rejected and reset. */
  finesse = false;
  finesseResets = 0;
  finesseMiss: FinesseMiss | null = null;
  private finesseChecked = 0;
  /** Coach piece timer: target pieces per second (0 = off). A piece not placed within 1/pace s is reset. */
  pace = 0;
  timeouts = 0;
  /** Engine time (frames) when the current piece's clock started. */
  pieceClock = 0;
  private clockCount = 0;
  burst: BurstState | null = null;
  /** Burst mode was on at some point (no personal best). */
  burstUsed = false;

  constructor(opts: GameOptions, o: { source?: LoadedReplay | null; coach?: boolean; startPiece?: number; countdown: boolean }) {
    this.opts = structuredCloneOpts(opts);
    this.source = o.source ?? null;
    this.engine = new Engine(this.opts);
    const k0 = o.startPiece ?? 0;
    if (this.source && k0 > 0) {
      const snap = this.source.analysis.pieceSnaps[k0];
      if (snap) {
        this.engine.restore(snap);
        const s = this.engine.s;
        s.time = 0;
        s.pieceStart = 0;
        s.left = { held: false, das: 0 };
        s.right = { held: false, das: 0 };
        s.lastDir = 0;
        s.soft = false;
        s.gravAcc = 0;
        s.lockTimer = 0;
        s.holdLocked = false;
        s.pieceInputs = 0;
        s.pieceKeys = [];
        s.pieceHeld = false;
        if (s.piece) {
          const sp = spawnPos(s.piece.type);
          s.piece = { type: s.piece.type, x: sp.x, y: sp.y, rot: 0 };
        }
        this.dirty = true;
        this.prefix = this.source.analysis.placements.slice(0, k0).map(toSpec);
      }
    }
    if (o.coach && this.source) {
      this.coach = {
        expected: this.source.analysis.placements,
        startPiece: k0,
        misses: new Map(),
        hinted: new Set(),
        hintVisible: false,
        firstTry: 0,
        judged: 0,
        streak: 0,
        bestStreak: 0,
      };
    }
    this.startLines = this.engine.s.stats.lines;
    this.undoStack.push(this.engine.snapshot());
    this.engine.onLock = (e) => {
      this.undoStack.push(e.snapshot());
      this.redoStack.length = 0;
    };
    this.countdownMs = o.countdown ? 1800 : 0;
    this.countdownStart = performance.now();
    if (!o.countdown) this.begin(performance.now());
  }

  get globalPiece(): number {
    return this.engine.s.stats.pieces;
  }

  private begin(now: number) {
    this.phase = "playing";
    this.startPerf = now;
    this.events.push({ t: "start" });
    if (this.burst) {
      this.burst.waiting = true;
      return;
    }
    // keys held through the countdown are "hoisted" (DAS pre-charged)
    for (const k of ["moveLeft", "moveRight", "softDrop"] as GameKey[]) {
      if (this.held.has(k)) this.apply("keydown", k, 0, true);
    }
  }

  frames(now: number): number {
    return (now - this.startPerf) / FRAME_MS;
  }

  /** Lines cleared in this session (excludes a pro prefix when practicing mid-game). */
  get linesThisSession(): number {
    return this.engine.s.stats.lines - this.startLines;
  }

  pause(now: number) {
    if (this.paused || this.phase === "ended") return;
    if (this.phase === "playing" && !this.burst?.waiting) {
      this.engine.advanceTo(this.frames(now));
      this.releaseAll(now);
      this.afterStep();
    }
    this.paused = true;
    this.pauseAt = now;
  }

  resume(now: number) {
    if (!this.paused) return;
    const d = now - this.pauseAt;
    this.startPerf += d;
    this.countdownStart += d;
    this.paused = false;
  }

  countdownInfo(now: number): { text: string; p: number; n: number } | null {
    if (this.phase !== "countdown") return null;
    const el = (this.paused ? this.pauseAt : now) - this.countdownStart;
    const step = this.countdownMs / 3;
    const n = 3 - Math.floor(el / step);
    return { text: n === 3 ? "READY" : n === 2 ? "SET" : "GO", p: (el % step) / step, n };
  }

  tick(now: number) {
    if (this.paused || this.burst?.waiting) return;
    if (this.phase === "countdown") {
      if (now - this.countdownStart >= this.countdownMs) this.begin(this.countdownStart + this.countdownMs);
      return;
    }
    if (this.phase !== "playing") return;
    this.engine.advanceTo(this.frames(now));
    this.afterStep();
    this.checkPace();
  }

  /** Frames each piece gets at the current pace, or 0 when the timer is off. */
  get paceFrames(): number {
    return this.pace > 0 && this.coach && this.expectedNow() ? 60 / this.pace : 0;
  }

  /** 0..1 of the current piece's time left, or null when the timer is off. */
  paceLeft(): number | null {
    const lim = this.paceFrames;
    if (!lim) return null;
    if (this.phase !== "playing") return 1;
    return Math.max(0, 1 - (this.engine.time - this.pieceClock) / lim);
  }

  private checkPace() {
    const lim = this.paceFrames;
    if (!lim || this.phase !== "playing" || this.engine.s.over) return;
    if (this.engine.time - this.pieceClock < lim) return;
    const c = this.coach!;
    const i = this.engine.placements.length;
    const index = this.globalPiece;
    c.misses.set(index, (c.misses.get(index) ?? 0) + 1);
    c.streak = 0;
    this.restore(this.undoStack[i]);
    this.undoStack.length = i + 1;
    this.redoStack.length = 0;
    this.judgedLocal = Math.min(this.judgedLocal, i);
    this.finesseChecked = Math.min(this.finesseChecked, i);
    this.finesseMiss = null;
    this.dirty = true;
    this.timeouts++;
    this.events.push({ t: "timeout", index });
  }

  private apply(type: "keydown" | "keyup", key: GameKey, t: number, hoisted = false) {
    const e = this.engine;
    // quantize up to 0.1 frame so the recording replays bit-exactly
    let q = Math.ceil(Math.max(t, e.time) * 10 - 1e-6) / 10;
    if (q < e.time) q = e.time;
    const rec = toRecorded(q, type, key, hoisted);
    const tq = rec.frame + rec.data.subframe;
    this.recorded.push(rec);
    e.input(type, key, Math.max(tq, e.time), hoisted);
  }

  keyDown(key: GameKey, now: number) {
    if (this.paused || this.held.has(key)) return;
    this.held.add(key);
    if (this.phase !== "playing" || this.burst?.waiting) return;
    this.apply("keydown", key, this.frames(now));
    this.afterStep();
  }

  keyUp(key: GameKey, now: number) {
    if (!this.held.has(key)) return;
    this.held.delete(key);
    if (this.phase !== "playing" || this.burst?.waiting) return;
    this.apply("keyup", key, this.frames(now));
    this.afterStep();
  }

  releaseAll(now: number) {
    for (const k of [...this.held]) this.keyUp(k, now);
  }

  private afterStep() {
    const e = this.engine;
    if (this.finesse) this.checkFinesse();
    else this.finesseChecked = e.placements.length;
    if (this.coach) this.judge();
    if (e.placements.length !== this.clockCount) {
      this.clockCount = e.placements.length;
      this.pieceClock = e.time;
    }
    this.checkBurst();
    if (e.s.over && this.phase === "playing") {
      this.phase = "ended";
      this.events.push({ t: "end" });
    }
  }

  private judge() {
    const c = this.coach!;
    const e = this.engine;
    while (this.judgedLocal < e.placements.length) {
      const p = e.placements[this.judgedLocal];
      const exp = c.expected[p.index];
      const cells = p.cells.map((i) => [i % 10, Math.floor(i / 10)] as [number, number]);
      if (!exp) {
        this.judgedLocal++;
        continue;
      }
      if (this.matchesPro(p)) {
        if (!c.misses.has(p.index) && !c.hinted.has(p.index)) {
          c.firstTry++;
          c.streak++;
          c.bestStreak = Math.max(c.bestStreak, c.streak);
        }
        c.judged++;
        c.hintVisible = false;
        this.judgedLocal++;
        this.events.push({ t: "right", cells, index: p.index });
      } else {
        c.misses.set(p.index, (c.misses.get(p.index) ?? 0) + 1);
        c.streak = 0;
        const snap = this.undoStack[this.judgedLocal];
        this.restore(snap);
        this.undoStack.length = this.judgedLocal + 1;
        this.dirty = true;
        this.events.push({ t: "wrong", cells, index: p.index });
        // engine.over may have been set by the wrong placement; restore cleared it
        return;
      }
    }
  }

  /** Rejects any new placement that took more key presses than needed and resets the piece. */
  private checkFinesse() {
    const e = this.engine;
    this.finesseChecked = Math.min(this.finesseChecked, e.placements.length);
    while (this.finesseChecked < e.placements.length) {
      const i = this.finesseChecked;
      const p = e.placements[i];
      // In coach mode, a placement off the pro's spot is the coach's to reject; judging its
      // finesse would put a REDO ghost on the wrong spot and hide the coach's correction.
      if (this.coach && !this.matchesPro(p)) return;
      const miss = this.finesseFault(p);
      if (!miss) {
        this.finesseChecked++;
        this.finesseMiss = null;
        continue;
      }
      this.restore(this.undoStack[i]);
      this.undoStack.length = i + 1;
      this.redoStack.length = 0;
      this.judgedLocal = Math.min(this.judgedLocal, i);
      this.dirty = true;
      this.finesseResets++;
      this.finesseMiss = miss;
      this.events.push({ t: "finesse", miss });
      return;
    }
  }

  /** True when there is no pro placement to compare against, or this one lands where the pro did. */
  private matchesPro(p: Placement): boolean {
    const exp = this.coach?.expected[p.index];
    return !exp || (exp.type === p.type && exp.cells.join() === p.cells.join());
  }

  private finesseFault(p: Placement): FinesseMiss | null {
    const snap = this.undoStack[this.finesseChecked];
    if (!snap) return null;
    const key = cellsKey(p.type, p.x, p.y, p.rot);
    // Like the stat: 180 is optional, so the target count is measured without it.
    const path = findPath(snap.board, p.type, null, key, { allow180: false, allowSoft: false });
    if (!path) return null; // needs a soft drop (tuck / spin): nothing to judge
    const lastHold = p.keys.lastIndexOf("hold");
    const pressed = p.keys.slice(lastHold + 1);
    const inputs = pressed.filter((k) => k !== "softDrop" && k !== "hardDrop").length;
    if (inputs <= path.length && !p.softDropped) return null;
    let path180: Action[] | null = null;
    if (this.opts.allow180) {
      const p180 = findPath(snap.board, p.type, null, key, { allow180: true, allowSoft: false });
      if (p180 && p180.length < path.length) path180 = p180;
    }
    return {
      type: p.type,
      x: p.x,
      y: p.y,
      rot: p.rot,
      cells: p.cells.map((c) => [c % 10, Math.floor(c / 10)] as [number, number]),
      pressed,
      inputs,
      optimal: path.length,
      softDropped: p.softDropped,
      path,
      path180,
    };
  }

  private restore(snap: EngineState) {
    this.engine.restore(snap, true, true);
    this.engine.resetActive();
    // every rewind (wrong spot, finesse, timeout, undo) gives the piece a fresh clock
    this.clockCount = this.engine.placements.length;
    this.pieceClock = this.engine.time;
    // the physical keys still held keep their state; make sure soft drop / DAS state is coherent
    if (this.phase === "ended" && !this.engine.s.over) this.phase = "playing";
  }

  undo(): boolean {
    if (this.phase === "countdown") return false;
    if (this.undoStack.length < 2) return false;
    const cur = this.undoStack.pop()!;
    const prev = this.undoStack[this.undoStack.length - 1];
    this.redoStack.push({ snap: cur, removed: this.engine.placements.slice(prev.placementsLen) });
    this.restore(prev);
    this.judgedLocal = Math.min(this.judgedLocal, this.engine.placements.length);
    if (this.coach) this.coach.hintVisible = false;
    this.finesseChecked = Math.min(this.finesseChecked, this.engine.placements.length);
    this.finesseMiss = null;
    this.dirty = true;
    this.undos++;
    if (this.burst?.waiting) this.burst.snap = null;
    this.events.push({ t: "undo" });
    return true;
  }

  redo(): boolean {
    if (!this.redoStack.length) return false;
    const r = this.redoStack.pop()!;
    this.undoStack.push(r.snap);
    this.restore(r.snap);
    this.engine.placements.push(...r.removed);
    this.judgedLocal = Math.min(this.judgedLocal, this.engine.placements.length);
    this.finesseChecked = this.engine.placements.length;
    if (this.burst?.waiting) this.burst.snap = null;
    this.events.push({ t: "undo" });
    return true;
  }

  // ---------- burst mode ----------
  /** Pieces taken from the queue so far: placed, in hold, or active. */
  private dealt(): number {
    const s = this.engine.s;
    return s.stats.pieces + (s.hold ? 1 : 0) + (s.piece ? 1 : 0);
  }

  setBurst(on: boolean, now: number) {
    if (on === !!this.burst) return;
    if (!on) {
      const wasWaiting = this.burst!.waiting;
      this.burst = null;
      if (wasWaiting && this.phase === "playing") this.go(now);
      return;
    }
    this.burstUsed = true;
    this.burst = { waiting: false, endDealt: 0, startTime: 0, startPieces: 0, snap: null, undoLen: 0, snapDone: false, runs: [], redos: 0 };
    if (this.phase === "countdown") return; // begin() starts it waiting
    if (this.phase === "playing" && !this.paused) this.engine.advanceTo(this.frames(now));
    this.freeze();
  }

  /** Stops the game where it is until the next burst starts. Keys stay physically held. */
  private freeze() {
    const b = this.burst!;
    if (this.phase === "playing" && !b.waiting) {
      for (const k of this.held) this.apply("keyup", k, this.engine.time);
    }
    b.waiting = true;
  }

  /** Resumes play from the frozen engine time, keeping DAS / soft drop for keys held while waiting. */
  private go(now: number) {
    // while paused, resume() adds the paused span to startPerf
    this.startPerf = (this.paused ? this.pauseAt : now) - this.engine.time * FRAME_MS;
    for (const k of ["moveLeft", "moveRight", "softDrop"] as GameKey[]) {
      if (this.held.has(k)) this.apply("keydown", k, this.engine.time, true);
    }
  }

  /** Starts the next burst. */
  startBurst(now: number): boolean {
    const b = this.burst;
    if (!b || !b.waiting || this.paused || this.phase !== "playing") return false;
    b.snap = this.engine.snapshot();
    b.undoLen = this.undoStack.length;
    b.snapDone = false;
    b.startTime = this.engine.time;
    b.startPieces = this.engine.s.stats.pieces;
    b.endDealt = this.dealt() + this.opts.nextCount;
    b.waiting = false;
    this.go(now);
    this.afterStep();
    return true;
  }

  private checkBurst() {
    const b = this.burst;
    const e = this.engine;
    if (!b || b.waiting || this.phase !== "playing") return;
    // the game can also end mid-burst (40 lines reached, top out): that burst counts as run too
    const over = !!e.s.over;
    if (!over && this.dealt() <= b.endDealt) return;
    const run = { frames: (over ? e.s.overTime : e.time) - b.startTime, pieces: e.s.stats.pieces - b.startPieces };
    b.runs.push(run);
    b.snapDone = true;
    if (over) b.waiting = true;
    else this.freeze();
    this.events.push({ t: "burst", ...run });
  }

  /** Time actually played in kept bursts (frames): redone attempts and the waits don't count. */
  get burstFrames(): number {
    const b = this.burst;
    if (!b) return 0;
    const kept = b.runs.reduce((a, r) => a + r.frames, 0);
    return kept + (b.waiting ? 0 : this.engine.time - b.startTime);
  }

  /** Whether redoBurst() would do anything. */
  get canRedoBurst(): boolean {
    const b = this.burst;
    return !!b?.snap && (!b.waiting || b.snapDone);
  }

  /** Back to the start of the burst in progress, or of the last finished one (dropping its time). */
  redoBurst(): boolean {
    const b = this.burst;
    if (!b || !this.canRedoBurst || this.paused) return false;
    if (b.snapDone) b.runs.pop();
    if (!b.waiting) for (const k of this.held) this.apply("keyup", k, this.engine.time);
    b.waiting = true;
    b.snapDone = false;
    this.restore(b.snap!);
    this.undoStack.length = b.undoLen;
    this.redoStack.length = 0;
    this.judgedLocal = Math.min(this.judgedLocal, this.engine.placements.length);
    this.finesseChecked = Math.min(this.finesseChecked, this.engine.placements.length);
    this.finesseMiss = null;
    if (this.coach) this.coach.hintVisible = false;
    this.dirty = true;
    b.redos++;
    this.events.push({ t: "undo" });
    return true;
  }

  // ---------- coach helpers ----------
  expectedNow(): Placement | null {
    if (!this.coach) return null;
    return this.coach.expected[this.globalPiece] ?? null;
  }

  hintPath(): Action[] | null {
    const exp = this.expectedNow();
    const p = this.engine.s.piece;
    if (!exp || !p) return null;
    const key = cellsKey(exp.type, exp.x, exp.y, exp.rot);
    if (p.type !== exp.type) {
      const sp = spawnPos(exp.type);
      return findPath(this.engine.s.board, exp.type, { ...sp, rot: 0 }, key);
    }
    return findPath(this.engine.s.board, p.type, { x: p.x, y: p.y, rot: p.rot }, key);
  }

  autoPlace(): boolean {
    const exp = this.expectedNow();
    if (!exp || this.phase !== "playing" || !this.coach || this.burst?.waiting) return false;
    this.coach.hinted.add(this.globalPiece);
    this.dirty = true;
    const ok = this.engine.forcePlace(exp.type, exp.x, exp.y, exp.rot, exp.spin !== "none");
    this.afterStep();
    return ok;
  }

  revealHint() {
    if (!this.coach || !this.expectedNow()) return;
    this.coach.hintVisible = true;
    this.coach.hinted.add(this.globalPiece);
  }

  // ---------- export ----------
  exportTTR(username: string): string | null {
    const e = this.engine;
    if (e.s.stats.pieces - (this.coach?.startPiece ?? 0) <= 0 && !this.prefix.length) return null;
    if (e.placements.length === 0) return null;
    const source = this.source ? `${this.source.rep.meta.username} · ${this.source.ref.name}` : undefined;
    if (!this.dirty) {
      return buildTTR({ opts: this.opts, events: this.recorded, engine: e, username, endReason: e.s.over, source });
    }
    const specs = [...this.prefix, ...e.placements.map(toSpec)];
    // Fallback: zero gravity makes every placement reachable by a calm key sequence.
    const r = synthesize(this.opts, specs) ?? synthesize(this.opts, specs, true);
    if (!r) return null;
    // keep what was really pressed: the synthesized stream only reproduces the placements
    const real: (RealPieceInputs | null)[] = [
      ...this.prefix.map(() => null),
      ...e.placements.map((p) => ({ inputs: p.inputs, optimal: p.optimal, faults: p.faults, keys: p.keys.slice(), soft: p.softDropped })),
    ];
    applyRealInputs(r.engine, real);
    return buildTTR({ opts: r.engine.opts, events: r.events, engine: r.engine, username, endReason: r.engine.s.over, synthesized: true, source, real });
  }
}

export function toSpec(p: Placement): PlacementSpec {
  return { type: p.type, key: cellsKey(p.type, p.x, p.y, p.rot), held: p.held, lockTime: p.lockTime };
}
