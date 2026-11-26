// .ttr parsing, simulation, seeking and export.
import {
  DEFAULT_HANDLING,
  Engine,
  EngineState,
  GameKey,
  GAME_KEYS,
  GameOptions,
  Handling,
  ModeId,
  Placement,
  RecordedEvent,
  modeOptions,
} from "./engine";

export interface InputEv {
  t: number; // frames (frame + subframe)
  type: "keydown" | "keyup";
  key: GameKey;
  hoisted: boolean;
}

export interface ReplayMeta {
  username: string;
  country?: string;
  date: string;
  gamemode: string;
  finalTimeMs?: number;
  pps?: number;
  lines?: number;
  pieces?: number;
  inputs?: number;
  score?: number;
  holds?: number;
  finesseFaults?: number;
  reason?: string;
}

/**
 * What the player really pressed for each piece. Synthesized replays (games that used undo) replay a clean
 * input stream, so without this their finesse would always read 100%.
 */
export interface RealPieceInputs {
  inputs: number;
  optimal: number;
  faults: number;
  keys: GameKey[];
  soft: boolean;
}

export interface ParsedReplay {
  id: string;
  mode: ModeId;
  opts: GameOptions;
  events: InputEv[];
  endFrame: number;
  meta: ReplayMeta;
  warnings: string[];
  real: (RealPieceInputs | null)[] | null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function parseTTR(text: string, fallbackId = "replay"): ParsedReplay {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("File is not valid JSON — is this a .ttr replay?");
  }
  const warnings: string[] = [];
  let rawEvents: any[] | undefined;
  let options: any;
  if (raw?.replay?.events) {
    rawEvents = raw.replay.events;
    options = raw.replay.options;
  } else if (Array.isArray(raw?.data?.events)) {
    rawEvents = raw.data.events;
  } else if (Array.isArray(raw?.data) && raw.data[0]?.replays?.[0]?.events) {
    rawEvents = raw.data[0].replays[0].events;
  } else if (raw?.replay?.rounds || raw?.gamemode === "league" || raw?.ismulti) {
    throw new Error("Multiplayer (league / custom room) replays aren't supported yet — load a 40L, Blitz or Zen replay.");
  }
  if (!rawEvents) throw new Error("Couldn't find replay events in this file.");
  if (!options) {
    const full = rawEvents.find((e) => e.type === "full");
    options = full?.data?.options ?? {};
  }
  const gm: string = raw.gamemode ?? raw.gametype ?? options.gamemode ?? "custom";
  const mode: ModeId = gm === "40l" ? "40l" : gm === "blitz" ? "blitz" : "zen";
  const hd = options.handling ?? {};
  const handling: Handling = {
    das: num(hd.das, DEFAULT_HANDLING.das),
    arr: num(hd.arr, DEFAULT_HANDLING.arr),
    sdf: num(hd.sdf, 6),
    dcd: num(hd.dcd, 0),
    cancel: !!hd.cancel,
    safelock: !!hd.safelock,
  };
  const seed = num(options.seed, 1);
  const opts = modeOptions(mode, seed, handling);
  if (options.g !== undefined) opts.gravity = num(options.g, opts.gravity);
  if (options.locktime !== undefined) opts.lockDelay = num(options.locktime, 30);
  if (options.nextcount !== undefined) opts.nextCount = num(options.nextcount, 5);
  if (options.allow180 !== undefined) opts.allow180 = !!options.allow180;
  opts.noSzo = !!options.no_szo;
  if (mode === "zen" && options.objective_type === "lines" && options.objective_count)
    opts.objectiveLines = num(options.objective_count, 0);
  if (options.bagtype && options.bagtype !== "7-bag") warnings.push(`Bag type "${options.bagtype}" is simulated as 7-bag.`);
  if (options.kickset && options.kickset !== "SRS+") warnings.push(`Kick table "${options.kickset}" is simulated as SRS+.`);
  if (gm !== "40l" && gm !== "blitz" && gm !== "zen") warnings.push(`Game mode "${gm}" is simulated as free play.`);

  const events: InputEv[] = [];
  let endFrame = 0;
  for (const e of rawEvents) {
    if (typeof e.frame === "number") endFrame = Math.max(endFrame, e.frame);
    if ((e.type === "keydown" || e.type === "keyup") && GAME_KEYS.includes(e.data?.key)) {
      events.push({
        t: e.frame + num(e.data.subframe, 0),
        type: e.type,
        key: e.data.key,
        hoisted: !!e.data.hoisted,
      });
    }
  }
  events.sort((a, b) => a.t - b.t);
  const stats = raw?.replay?.results?.stats ?? raw?.endcontext ?? {};
  const user = raw.users?.[0] ?? raw.user ?? {};
  const meta: ReplayMeta = {
    username: user.username ?? "unknown",
    country: user.country ?? undefined,
    date: raw.ts ?? new Date().toISOString(),
    gamemode: gm,
    finalTimeMs: num(stats.finaltime ?? stats.finalTime, NaN) || undefined,
    pps: raw?.replay?.results?.aggregatestats?.pps,
    lines: stats.lines ?? stats.clears?.lines,
    pieces: stats.piecesplaced,
    inputs: stats.inputs,
    score: stats.score,
    holds: stats.holds,
    finesseFaults: stats.finesse?.faults,
    reason: raw?.replay?.results?.gameoverreason ?? stats.gameoverreason,
  };
  const realRaw = options?.ttrtrain?.real;
  const real: ParsedReplay["real"] = Array.isArray(realRaw)
    ? realRaw.map((r: any) =>
        Array.isArray(r) ? { inputs: num(r[0], 0), optimal: num(r[1], -1), faults: num(r[2], 0), keys: String(r[3] ?? "").split(",").filter((k) => GAME_KEYS.includes(k as GameKey)) as GameKey[], soft: !!r[4] } : null
      )
    : null;
  return { id: String(raw.id ?? raw._id ?? fallbackId), mode, opts, events, endFrame, meta, warnings, real };
}

function num(v: any, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** Full simulation; returns final engine + snapshots at each piece start. */
export interface Analysis {
  engine: Engine;
  placements: Placement[];
  pieceSnaps: EngineState[]; // pieceSnaps[k] = state when piece k became active (index 0 = start)
  endTime: number;
}

export function analyze(rep: ParsedReplay): Analysis {
  const e = new Engine(structuredCloneOpts(rep.opts));
  e.emitFx = false;
  const pieceSnaps: EngineState[] = [e.snapshot()];
  e.onLock = (en) => pieceSnaps.push(en.snapshot());
  for (const ev of rep.events) {
    if (e.s.over) break;
    e.input(ev.type, ev.key, ev.t, ev.hoisted);
  }
  if (!e.s.over) e.advanceTo(Math.max(e.time, rep.endFrame + 1));
  const endTime = e.s.over ? e.s.overTime : e.time;
  if (rep.real) applyRealInputs(e, rep.real);
  return { engine: e, placements: e.placements.slice(), pieceSnaps, endTime };
}

/** Puts the player's real per-piece inputs back onto a synthesized replay's placements and stats. */
export function applyRealInputs(e: Engine, real: (RealPieceInputs | null)[]) {
  const st = e.s.stats;
  for (let i = 0; i < e.placements.length; i++) {
    const r = real[i];
    if (!r) continue;
    const p = e.placements[i];
    st.inputs += r.keys.length - p.keys.length; // stats.inputs counts every keydown
    if (p.faults > 0) st.finesseFaults -= p.faults;
    else st.perfectPieces--;
    if (r.faults > 0) st.finesseFaults += r.faults;
    else st.perfectPieces++;
    e.placements[i] = { ...p, inputs: r.inputs, optimal: r.optimal, faults: r.faults, keys: r.keys, softDropped: p.softDropped || r.soft };
  }
}

export function structuredCloneOpts(o: GameOptions): GameOptions {
  return { ...o, handling: { ...o.handling } };
}

/** Seekable replay player with periodic checkpoints. */
export class ReplayPlayer {
  rep: ParsedReplay;
  engine: Engine;
  idx = 0;
  checkpoints: { time: number; idx: number; snap: EngineState }[] = [];
  endTime: number;

  constructor(rep: ParsedReplay, endTime: number) {
    this.rep = rep;
    this.endTime = endTime;
    this.engine = new Engine(structuredCloneOpts(rep.opts));
    this.engine.emitFx = false;
    // build checkpoints every 120 frames
    let next = 0;
    const e = this.engine;
    this.checkpoints.push({ time: 0, idx: 0, snap: e.snapshot() });
    for (let i = 0; i < rep.events.length; i++) {
      const ev = rep.events[i];
      while (ev.t >= next + 120) {
        next += 120;
        e.advanceTo(next);
        if (e.s.over) break;
        this.checkpoints.push({ time: next, idx: i, snap: e.snapshot() });
      }
      if (e.s.over) break;
      e.input(ev.type, ev.key, ev.t, ev.hoisted);
    }
    this.reset();
  }

  reset() {
    this.engine = new Engine(structuredCloneOpts(this.rep.opts));
    this.idx = 0;
  }

  /** Advance (emitting fx) to time t. */
  playTo(t: number) {
    const e = this.engine;
    const evs = this.rep.events;
    while (this.idx < evs.length && evs[this.idx].t <= t && !e.s.over) {
      const ev = evs[this.idx++];
      e.input(ev.type, ev.key, ev.t, ev.hoisted);
    }
    if (!e.s.over) e.advanceTo(Math.min(t, this.endTime));
  }

  seek(t: number) {
    if (t < this.engine.time - 1e-6 || t - this.engine.time > 240) {
      let cp = this.checkpoints[0];
      for (const c of this.checkpoints) if (c.time <= t) cp = c;
      const e = new Engine(structuredCloneOpts(this.rep.opts));
      e.restore(cp.snap);
      // placements before checkpoint are not kept by restore on a fresh engine; rebuild lazily
      this.engine = e;
      this.idx = cp.idx;
      if (cp.time > 0) {
        // fresh engine has no placements list; fill from a quick resim is unnecessary for rendering
      }
    }
    this.engine.emitFx = false;
    this.playTo(t);
    this.engine.fx.length = 0;
    this.engine.emitFx = true;
  }
}

// ---------- export ----------
export interface ExportInput {
  opts: GameOptions;
  events: RecordedEvent[];
  engine: Engine;
  username: string;
  endReason: string | null;
  synthesized?: boolean;
  /** Real per-piece inputs to keep with a synthesized replay (null for pieces that weren't played live). */
  real?: (RealPieceInputs | null)[];
  source?: string;
}

export function buildTTR(x: ExportInput): string {
  const e = x.engine;
  const st = e.s.stats;
  const endFrame = Math.ceil(e.s.over ? e.s.overTime : e.time);
  const timeMs = (e.s.over ? e.s.overTime : e.time) * (1000 / 60);
  const id = Math.random().toString(16).slice(2, 14).padEnd(12, "0");
  const gm = x.opts.mode;
  const out = {
    id,
    gamemode: gm,
    ts: new Date().toISOString(),
    users: [{ id: "local", username: x.username, avatar_revision: 0, banner_revision: 0, flags: 0, country: null }],
    replay: {
      frames: endFrame,
      events: [
        { frame: 0, type: "start", data: {} },
        ...x.events,
        { frame: endFrame, type: "end", data: { reason: x.endReason === "timeup" ? "clear" : x.endReason ?? "retry" } },
      ],
      options: {
        version: 19,
        seed: x.opts.seed,
        objective_type: gm === "40l" ? "lines" : gm === "blitz" ? "time" : "none",
        objective_count: x.opts.objectiveLines || undefined,
        objective_time: x.opts.timeLimit ? Math.round((x.opts.timeLimit / 60) * 1000) : undefined,
        g: x.opts.gravity,
        locktime: x.opts.lockDelay,
        nextcount: x.opts.nextCount,
        allow180: x.opts.allow180,
        bagtype: "7-bag",
        no_szo: !!x.opts.noSzo,
        kickset: "SRS+",
        handling: { ...x.opts.handling, may20g: true },
        ttrtrain: {
          synthesized: !!x.synthesized,
          source: x.source ?? null,
          ...(x.real ? { real: x.real.map((r) => (r ? [r.inputs, r.optimal, r.faults, r.keys.join(","), r.soft ? 1 : 0] : null)) } : {}),
        },
      },
      results: {
        aggregatestats: { apm: 0, pps: st.pieces / Math.max(1e-6, timeMs / 1000), vsscore: 0 },
        stats: {
          lines: st.lines,
          inputs: st.inputs,
          holds: st.holds,
          score: st.score,
          level: st.level,
          piecesplaced: st.pieces,
          topcombo: Math.max(0, st.maxCombo),
          topbtb: Math.max(0, st.maxB2B),
          tspins: st.tspins,
          clears: {
            singles: st.singles,
            doubles: st.doubles,
            triples: st.triples,
            quads: st.quads,
            allclear: st.allClears,
          },
          finesse: { faults: st.finesseFaults, perfectpieces: st.perfectPieces, combo: 0 },
          finaltime: Math.round(timeMs),
        },
        gameoverreason: x.endReason ?? "retry",
      },
    },
    version: 1,
  };
  return JSON.stringify(out);
}

export function toRecorded(t: number, type: "keydown" | "keyup", key: GameKey, hoisted = false): RecordedEvent {
  // quantize to 0.1-frame resolution
  let frame = Math.floor(t + 1e-9);
  let sub = Math.round((t - frame) * 10) / 10;
  if (sub >= 1) {
    frame += 1;
    sub = 0;
  }
  const data: RecordedEvent["data"] = { key, subframe: sub };
  if (hoisted) data.hoisted = true;
  return { frame, type, data };
}
