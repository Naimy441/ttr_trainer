"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GameKey, GameOptions, ModeId, modeOptions } from "@/lib/engine/engine";
import { ACTION_LABEL, Action } from "@/lib/engine/finesse";
import { PieceType } from "@/lib/engine/pieces";
import { ReplayPlayer, structuredCloneOpts } from "@/lib/engine/replay";
import { randomSeed } from "@/lib/engine/rng";
import { FinesseMiss, LiveSession, LoadedReplay } from "@/lib/game/session";
import { BH, BOARD_CROP, BW, BX, BY, HOLD, LH, LW, NEXT, Renderer, RenderView, HintGhost, ReviewOverlay } from "@/lib/render/renderer";
import { attachTouch } from "@/lib/touch";
import { useMobile } from "@/lib/useMobile";
import { sfx } from "@/lib/audio/sfx";
import { Settings, paceTime, prettyCode, submitPB, loadPBs } from "@/lib/settings";
import { fmtTime } from "@/lib/storage";
import { bgPulse } from "./Background";
import { Logo, MiniPiece } from "./ui";
import ReviewPanel, { ReviewState } from "./ReviewPanel";
import { loadReview, runReview } from "@/lib/review/client";
import { LOCAL_FEATURES } from "@/lib/features";
import { Candidate, GameReview, RATING_META } from "@/lib/review/types";
import { PlanStep, planAfter } from "@/lib/review/analyze";
import { DrillRun, DrillStats, wellLabel } from "@/lib/drill/drill";

export type GameConfig =
  | { kind: "play"; mode: ModeId; source?: LoadedReplay | null }
  | { kind: "coach"; source: LoadedReplay; startPiece: number }
  | { kind: "watch"; source: LoadedReplay; startPiece?: number; review?: boolean }
  | { kind: "drill"; run: DrillRun };

interface Props {
  config: GameConfig;
  settings: Settings;
  setSettings: (s: Settings) => void;
  onExit: () => void;
  onNavigate: (c: GameConfig) => void;
  onSaveGame: (text: string, name: string) => Promise<{ id: string } | null>;
  onWatchSaved: (id: string) => void;
  onReviewSaved: (id: string) => void;
  onGameStart: () => void;
  onCycleBackground: () => void;
  onOpenSettings: () => void;
  bgLabel: string;
}

/** Review panel sits right of the Next queue (the player box moves to the left column in Watch). */
const REVIEW_X = NEXT.x + NEXT.w + 16;
const REVIEW_PW = 548;
const REVIEW_STAGE_W = REVIEW_X + REVIEW_PW + 8;

const MS = 1000 / 60;

interface ResultData {
  mode: ModeId;
  reason: string;
  timeMs: number;
  pieces: number;
  pps: number;
  kpp: number;
  finesse: number;
  faults: number;
  lines: number;
  score: number;
  holds: number;
  quads: number;
  tspins: number;
  maxCombo: number;
  maxB2B: number;
  pb: boolean;
  prevPb: number | null;
  proTimeMs: number | null;
  proName: string | null;
  coach: null | { accuracy: number; firstTry: number; judged: number; misses: [number, number][]; bestStreak: number };
  finesseResets: number | null;
  timerResets: { pace: number; count: number } | null;
  savedId: string | null;
}

interface BurstUi {
  waiting: boolean;
  canRedo: boolean;
}

interface CoachUi {
  piece: number;
  total: number;
  firstTry: number;
  judged: number;
  streak: number;
  missesHere: number;
  hintVisible: boolean;
  expType: PieceType | null;
  needsHold: boolean;
  path: Action[] | null;
  proKeys: string[];
  done: boolean;
  /** pieces this coach run covers (from the start piece to the end of the replay) */
  runPieces: number;
  timeouts: number;
  startPiece: number;
}

interface DrillUi {
  number: number;
  well: string;
  len: number;
  pro: string;
  stats: DrillStats;
  last: DrillRun["last"];
  /** the situation is finished and the next one is about to start */
  done: boolean;
}

interface WatchUi {
  playing: boolean;
  speed: number;
  piece: number;
  total: number;
  showHint: boolean;
  path: Action[] | null;
  proKeys: string[];
  faults: number;
  type: PieceType | null;
  end: number;
}

class WatchCtl {
  player: ReplayPlayer;
  t = 0;
  playing = true;
  speed = 1;
  end: number;
  src: LoadedReplay;
  constructor(src: LoadedReplay, startPiece = 0) {
    this.src = src;
    this.end = src.analysis.endTime;
    this.player = new ReplayPlayer(src.rep, this.end);
    if (startPiece > 0) this.seekPiece(startPiece);
  }
  update(dt: number) {
    if (!this.playing) return;
    this.t = Math.min(this.end, this.t + dt * 60 * this.speed);
    this.player.playTo(this.t);
    if (this.t >= this.end) this.playing = false;
  }
  seek(t: number) {
    this.t = Math.max(0, Math.min(this.end, t));
    this.player.seek(this.t);
  }
  get piece() {
    return this.player.engine.s.stats.pieces;
  }
  seekPiece(k: number) {
    const pl = this.src.analysis.placements;
    k = Math.max(0, Math.min(pl.length, k));
    this.seek(k <= 0 ? 0 : pl[k - 1].lockTime + 0.0005);
  }
  held(): Set<GameKey> {
    const h = new Set<GameKey>();
    for (const ev of this.src.rep.events) {
      if (ev.t > this.t) break;
      if (ev.type === "keydown") h.add(ev.key);
      else h.delete(ev.key);
    }
    return h;
  }
}

function configSource(config: GameConfig): LoadedReplay | null {
  if (config.kind === "play") return config.source ?? null;
  if (config.kind === "drill") return config.run.current.src;
  return config.source;
}

function makeOpts(config: GameConfig, settings: Settings): GameOptions {
  if (config.kind === "play" && !config.source) return modeOptions(config.mode, randomSeed(), settings.handling);
  const src = configSource(config)!;
  const o = structuredCloneOpts(src.rep.opts);
  o.handling = { ...settings.handling };
  return o;
}

function splitTime(ms: number): [string, string] {
  const f = fmtTime(ms);
  const i = f.indexOf(".");
  return i < 0 ? [f, ""] : [f.slice(0, i), f.slice(i)];
}

function keyLabel(k: string): string {
  const m: Record<string, string> = {
    moveLeft: "←",
    moveRight: "→",
    softDrop: "↓",
    hardDrop: "⤓",
    rotateCW: "↻",
    rotateCCW: "↺",
    rotate180: "180",
    hold: "H",
  };
  return m[k] ?? k;
}

export default function GameScreen({
  config,
  settings,
  setSettings,
  onExit,
  onNavigate,
  onSaveGame,
  onWatchSaved,
  onReviewSaved,
  onGameStart,
  onCycleBackground,
  onOpenSettings,
  bgLabel,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  const sessRef = useRef<LiveSession | null>(null);
  const watchRef = useRef<WatchCtl | null>(null);
  const rendRef = useRef<Renderer | null>(null);
  const hudRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const hudCache = useRef<Record<string, string>>({});
  const scrubRef = useRef<HTMLInputElement>(null);
  const keysRef = useRef<Record<string, HTMLDivElement | null>>({});
  const [result, setResult] = useState<ResultData | null>(null);
  const [coachUi, setCoachUi] = useState<CoachUi | null>(null);
  const [drillUi, setDrillUi] = useState<DrillUi | null>(null);
  const drillRunRef = useRef<DrillRun | null>(config.kind === "drill" ? config.run : null);
  const drillDoneRef = useRef(false);
  const drillTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [finesseUi, setFinesseUi] = useState<{ miss: FinesseMiss | null; resets: number; clean: number } | null>(null);
  const [watchUi, setWatchUi] = useState<WatchUi | null>(null);
  const [burstUi, setBurstUi] = useState<BurstUi | null>(null);
  const [runId, setRunId] = useState(0);
  const [paused, setPaused] = useState(false);
  const [scale, setScale] = useState(1);
  const watchHintRef = useRef(false);
  const hudShakeRef = useRef<HTMLDivElement>(null);
  const lastStartRef = useRef<{ config: GameConfig; runId: number } | null>(null);
  // ---------- mobile (touch) layout ----------
  const mobile = useMobile();
  const mobileRef = useRef(mobile);
  const slotRef = useRef<HTMLDivElement>(null);
  const touchRef = useRef<HTMLDivElement>(null);
  const [queue, setQueue] = useState<{ hold: PieceType | null; locked: boolean; next: PieceType[] }>({ hold: null, locked: false, next: [] });
  // ---------- post-game review ----------
  const [review, setReview] = useState<ReviewState>({ status: "checking" });
  const [reviewOpen, setReviewOpen] = useState(LOCAL_FEATURES && config.kind === "watch" && !!config.review);
  const [showBetter, setShowBetter] = useState(true);
  const [showPlan, setShowPlan] = useState(true);
  const [planUi, setPlanUi] = useState<{ k: number; first: PieceType; steps: PlanStep[] } | null>(null);
  const planCache = useRef(new Map<string, PlanStep[] | null>());
  const reviewRef = useRef<{ state: ReviewState; open: boolean; better: boolean; plan: boolean }>({ state: review, open: reviewOpen, better: showBetter, plan: showPlan });
  const reviewAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    reviewRef.current = { state: review, open: reviewOpen, better: showBetter, plan: showPlan };
  }, [review, reviewOpen, showBetter, showPlan]);

  const isWatch = config.kind === "watch";
  const isDrill = config.kind === "drill";
  const src = configSource(config);
  const mode: ModeId = config.kind === "play" && !config.source ? config.mode : src!.rep.mode;
  const reviewWide = isWatch && reviewOpen;

  // load a saved review when watching; start one right away if asked to
  const startReview = useCallback(async () => {
    if (config.kind !== "watch") return;
    const ref = config.source.ref;
    const prev = reviewRef.current.state;
    reviewAbort.current?.abort();
    const ac = new AbortController();
    reviewAbort.current = ac;
    setReviewOpen(true);
    setReview({ status: "loading", progress: null, startedAt: performance.now() });
    try {
      const r = await runReview(ref.kind, ref.id, (p) => setReview((st) => (st.status === "loading" ? { ...st, progress: p } : st)), ac.signal);
      if (!ac.signal.aborted) setReview({ status: "ready", review: r });
    } catch (e) {
      if (ac.signal.aborted) {
        setReview(prev.status === "ready" ? prev : { status: "idle" });
        return;
      }
      setReview({ status: "error", error: (e as Error).message });
    }
  }, [config]);

  useEffect(() => {
    if (config.kind !== "watch" || !LOCAL_FEATURES) return;
    let alive = true;
    const ref = config.source.ref;
    void loadReview(ref.kind, ref.id).then((r) => {
      if (!alive) return;
      if (r) {
        setReview({ status: "ready", review: r });
        setReviewOpen(true);
      } else if (config.review) void startReview();
      else setReview({ status: "idle" });
    });
    return () => {
      alive = false;
    };
  }, [config, startReview]);

  // ---------- persistence ----------
  const persist = useCallback(
    async (s: LiveSession | null): Promise<string | null> => {
      if (!s || s.saved) return null;
      s.saved = true;
      if (s.linesThisSession <= 0) return null; // nothing worth keeping
      const text = s.exportTTR(settingsRef.current.username || "player");
      if (!text) return null;
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
      const kindTag = s.coach ? "coach" : s.source ? "seed" : "play";
      const t = s.engine.s.over ? s.engine.s.overTime : s.engine.time;
      const res = s.opts.mode === "blitz" ? `${s.engine.s.stats.score}pts` : fmtTime(t * MS).replace(":", "m").replace(".", "s");
      const name = `${s.opts.mode}_${kindTag}_${stamp}_${res}`;
      const r = await onSaveGame(text, name);
      return r?.id ?? null;
    },
    [onSaveGame]
  );

  // ---------- coach ui sync ----------
  const syncCoach = useCallback(() => {
    const s = sessRef.current;
    const b = s?.burst;
    setBurstUi(b ? { waiting: b.waiting, canRedo: s!.canRedoBurst } : null);
    if (!s?.coach) {
      setCoachUi(null);
      return;
    }
    const c = s.coach;
    const k = s.globalPiece;
    const exp = c.expected[k] ?? null;
    const cur = s.engine.s.piece;
    const path = c.hintVisible ? s.hintPath() : null;
    setCoachUi({
      piece: k,
      total: c.expected.length,
      firstTry: c.firstTry,
      judged: c.judged,
      streak: c.streak,
      missesHere: c.misses.get(k) ?? 0,
      hintVisible: c.hintVisible,
      expType: exp?.type ?? null,
      needsHold: !!exp && !!cur && cur.type !== exp.type,
      path,
      proKeys: exp?.keys ?? [],
      done: !exp,
      runPieces: c.expected.length - c.startPiece,
      timeouts: s.timeouts,
      startPiece: c.startPiece,
    });
  }, []);

  // ---------- drills ----------
  const syncDrill = useCallback(() => {
    const run = drillRunRef.current;
    if (!run) return;
    const cur = run.current;
    setDrillUi({
      number: run.number,
      well: wellLabel(run.well),
      len: cur.len,
      pro: cur.src.rep.meta.username,
      stats: { ...run.stats },
      last: run.last,
      done: drillDoneRef.current,
    });
  }, []);

  const nextDrill = useCallback(() => {
    const run = drillRunRef.current;
    if (!run || !drillDoneRef.current) return;
    if (drillTimer.current) clearTimeout(drillTimer.current);
    drillTimer.current = null;
    run.next();
    setRunId((x) => x + 1);
  }, []);

  /** The situation's last piece is down: score it, then move on to the next one. */
  const completeDrill = useCallback(
    (s: LiveSession) => {
      const run = drillRunRef.current;
      const c = s.coach;
      if (!run || !c || drillDoneRef.current) return;
      drillDoneRef.current = true;
      s.pause(performance.now());
      let misses = 0;
      for (const [k, n] of c.misses) if (k >= c.startPiece && k < c.endPiece) misses += n;
      const hinted = [...c.hinted].filter((k) => k >= c.startPiece && k < c.endPiece).length;
      run.record({ misses, hinted, firstTry: c.firstTry, judged: c.judged });
      if (run.last?.clean) sfx.finish();
      syncDrill();
      drillTimer.current = setTimeout(nextDrill, run.last?.clean ? 650 : 1800);
    },
    [syncDrill, nextDrill]
  );
  useEffect(
    () => () => {
      if (drillTimer.current) clearTimeout(drillTimer.current);
    },
    []
  );

  const syncWatch = useCallback(() => {
    const w = watchRef.current;
    if (!w) return;
    const k = w.piece;
    const pl = w.src.analysis.placements[k];
    setWatchUi({
      playing: w.playing,
      speed: w.speed,
      piece: k,
      total: w.src.analysis.placements.length,
      showHint: watchHintRef.current,
      path: null,
      proKeys: pl?.keys ?? [],
      faults: pl?.faults ?? 0,
      type: pl?.type ?? null,
      end: w.end,
    });
  }, []);

  const seekReview = useCallback(
    (k: number) => {
      const w = watchRef.current;
      if (!w) return;
      w.seekPiece(k);
      w.playing = false;
      syncWatch();
    },
    [syncWatch]
  );

  // ---------- results ----------
  const finish = useCallback(
    async (s: LiveSession) => {
      const e = s.engine;
      const st = e.s.stats;
      const t = s.burst && s.opts.mode !== "blitz" ? s.burstFrames : e.s.overTime;
      const timeMs = t * MS;
      const reason = e.s.over ?? "retry";
      let pb = false;
      const pbs = loadPBs();
      const prevPb = pbs[s.opts.mode]?.value ?? null;
      const completed = (s.opts.mode === "40l" && reason === "clear") || (s.opts.mode === "blitz" && reason === "timeup");
      if (completed && !s.coach && s.undos === 0 && s.finesseResets === 0 && !s.burstUsed) {
        pb = submitPB(s.opts.mode, s.opts.mode === "40l" ? timeMs : st.score, s.opts.mode === "40l");
        if (pb && prevPb !== null) sfx.personalBest();
      }
      const proPl = s.source?.analysis.placements;
      const c = s.coach;
      const data: ResultData = {
        mode: s.opts.mode,
        reason,
        timeMs,
        pieces: st.pieces,
        pps: st.pieces / Math.max(0.001, timeMs / 1000),
        kpp: st.inputs / Math.max(1, st.pieces),
        finesse: (st.perfectPieces / Math.max(1, st.pieces)) * 100,
        faults: st.finesseFaults,
        lines: st.lines,
        score: st.score,
        holds: st.holds,
        quads: st.quads,
        tspins: st.tspins,
        maxCombo: Math.max(0, st.maxCombo),
        maxB2B: Math.max(0, st.maxB2B),
        pb: pb && prevPb !== null,
        prevPb,
        proTimeMs: s.source ? s.source.analysis.endTime * MS : null,
        proName: s.source?.rep.meta.username ?? null,
        coach: c
          ? {
              accuracy: (c.firstTry / Math.max(1, c.judged)) * 100,
              firstTry: c.firstTry,
              judged: c.judged,
              misses: [...c.misses.entries()].sort((a, b) => b[1] - a[1]),
              bestStreak: c.bestStreak,
            }
          : null,
        finesseResets: s.finesse || s.finesseResets ? s.finesseResets : null,
        timerResets: c && (s.pace || s.timeouts) ? { pace: s.pace, count: s.timeouts } : null,
        savedId: null,
      };
      void proPl;
      setResult(data);
      const id = await persist(s);
      setResult((r) => (r ? { ...r, savedId: id ?? "" } : r));
    },
    [persist]
  );

  // ---------- layout ----------
  useEffect(() => {
    mobileRef.current = mobile;
    hudCache.current = {}; // the HUD spans are new elements after a layout switch
    // the desktop and mobile layouts each have their own <canvas>; bind the renderer to the live one
    const c = canvasRef.current;
    if (c && rendRef.current?.canvas !== c) {
      const old = rendRef.current;
      const r = new Renderer(c);
      const cs = getComputedStyle(document.documentElement);
      const disp = cs.getPropertyValue("--font-display-face").trim();
      const sans = cs.getPropertyValue("--font-geist-sans").trim();
      r.displayFont = disp || sans || "sans-serif";
      r.font = sans || "sans-serif";
      r.onPulse = (k) => bgPulse(k * 0.6);
      if (old) r.opts = old.opts;
      rendRef.current = r;
    }
    const fit = () => {
      const dpr = window.devicePixelRatio || 1;
      if (mobile) {
        const slot = slotRef.current;
        if (!slot) return;
        const s = Math.min(slot.clientWidth / BOARD_CROP.w, slot.clientHeight / BOARD_CROP.h);
        if (!(s > 0)) return;
        setScale(s);
        rendRef.current?.resize(s, Math.min(2, dpr), BOARD_CROP);
      } else {
        const s = Math.min(window.innerWidth / (reviewWide ? REVIEW_STAGE_W : LW), window.innerHeight / LH);
        setScale(s);
        rendRef.current?.resize(s, Math.min(2.5, dpr));
      }
    };
    fit();
    window.addEventListener("resize", fit);
    const ro = mobile && slotRef.current ? new ResizeObserver(fit) : null;
    if (ro && slotRef.current) ro.observe(slotRef.current);
    return () => {
      window.removeEventListener("resize", fit);
      ro?.disconnect();
    };
  }, [reviewWide, mobile]);

  // touch gestures (mobile, live play only)
  useEffect(() => {
    const el = touchRef.current;
    if (!mobile || isWatch || !el) return;
    const s0 = () => sessRef.current;
    return attachTouch(
      el,
      {
        tap: (k) => {
          const s = s0();
          if (!s) return;
          const t = performance.now();
          s.keyDown(k, t);
          s.keyUp(k, t);
        },
        down: (k) => s0()?.keyDown(k, performance.now()),
        up: (k) => s0()?.keyUp(k, performance.now()),
        undo: () => {
          const s = s0();
          if (!s || s.paused) return;
          s.undo();
          syncCoach();
        },
        toWall: (dir) => {
          const s = s0();
          if (!s) return;
          const key = dir > 0 ? "moveRight" : "moveLeft";
          // tap until the piece stops moving (instant, no DAS wait)
          for (let i = 0; i < 10; i++) {
            const t = performance.now();
            const before = s.engine.s.piece?.x;
            s.keyDown(key, t);
            s.keyUp(key, t);
            if (s.engine.s.piece?.x === before) break;
          }
        },
      },
      {
        cellPx: () => (rendRef.current?.scale ?? 1) * BW / 10,
        sens: () => settingsRef.current.touchSens,
        flick: () => settingsRef.current.touchFlick,
        wallFlick: () => (settingsRef.current.touchWallFlick >= 4 ? Infinity : settingsRef.current.touchWallFlick),
      }
    );
  }, [mobile, isWatch, syncCoach]);

  useEffect(() => {
    const r = rendRef.current;
    if (!r) return;
    r.opts = {
      ghost: settings.ghost,
      grid: settings.grid,
      particles: settings.particles,
      bump: settings.boardBump,
      actionText: settings.actionText,
      textSide: settings.actionTextSide,
    };
  }, [settings.ghost, settings.grid, settings.particles, settings.boardBump, settings.actionText, settings.actionTextSide]);

  // ---------- main session lifecycle ----------
  useEffect(() => {
    const st = settingsRef.current;
    rendRef.current?.clearEffects();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setResult(null);
    setPaused(false);
    if (config.kind === "watch") {
      watchRef.current = new WatchCtl(config.source, config.startPiece ?? 0);
      sessRef.current = null;
      syncWatch();
    } else {
      const opts = makeOpts(config, st);
      if (config.kind === "drill") {
        // a situation: the pro's board, hold and queue, judged for the next few pieces; never saved as a game
        const item = config.run.current;
        if (drillTimer.current) clearTimeout(drillTimer.current);
        drillTimer.current = null;
        drillDoneRef.current = false;
        sessRef.current = new LiveSession(opts, { source: item.src, coach: true, startPiece: item.start, endPiece: item.start + item.len, countdown: false });
        sessRef.current.saved = true;
        syncDrill();
      } else {
        sessRef.current = new LiveSession(opts, {
          source: src,
          coach: config.kind === "coach",
          startPiece: config.kind === "coach" ? config.startPiece : 0,
          // burst mode starts frozen, waiting for the first burst
          countdown: st.countdown && !st.burstMode,
        });
        sessRef.current.setBurst(st.burstMode, performance.now());
      }
      sessRef.current.finesse = st.finesseMode;
      sessRef.current.pace = st.coachPace;
      watchRef.current = null;
      syncCoach();
      setFinesseUi(st.finesseMode ? { miss: null, resets: 0, clean: 0 } : null);
      // once per game (dev StrictMode runs effects twice); a drill counts as one game
      const startKey = { config, runId };
      const prev = lastStartRef.current;
      if (!prev || prev.config !== config || (prev.runId !== runId && config.kind !== "drill")) onGameStart();
      lastStartRef.current = startKey;
    }
    const sessAtStart = sessRef.current;
    return () => {
      if (sessAtStart && !sessAtStart.saved && sessAtStart.engine.placements.length > 0) void persist(sessAtStart);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, runId]);

  // finesse mode can be switched mid-game (F)
  useEffect(() => {
    const s = sessRef.current;
    if (!s) return;
    s.finesse = settings.finesseMode;
    if (!s.finesse) s.finesseMiss = null;
    setFinesseUi(s.finesse ? { miss: null, resets: s.finesseResets, clean: s.engine.s.stats.perfectPieces } : null);
  }, [settings.finesseMode]);

  // burst mode can be switched mid-game (B)
  useEffect(() => {
    const s = sessRef.current;
    if (!s || drillRunRef.current) return;
    s.setBurst(settings.burstMode, performance.now());
    syncCoach();
  }, [settings.burstMode, syncCoach]);

  // the coach piece timer can be changed mid-game (settings); a new pace starts a fresh clock
  useEffect(() => {
    const s = sessRef.current;
    if (!s || s.pace === settings.coachPace) return;
    s.pace = settings.coachPace;
    s.pieceClock = s.engine.time;
    syncCoach();
  }, [settings.coachPace, syncCoach]);

  // closing / reloading the tab still saves the game in progress
  useEffect(() => {
    const h = () => {
      const s = sessRef.current;
      if (s && !s.saved && s.engine.placements.length > 0) void persist(s);
    };
    window.addEventListener("pagehide", h);
    return () => window.removeEventListener("pagehide", h);
  }, [persist]);

  const restart = useCallback(() => {
    const s = sessRef.current;
    if (s && !s.saved && s.engine.placements.length > 0) void persist(s);
    if (s) s.saved = true;
    setRunId((x) => x + 1);
  }, [persist]);

  // ---------- frame loop ----------
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastCount = -1;
    let lastPieceSeen = -1;
    let watchSyncT = 0;
    let lastPlanKey = "";
    let lastMiss: FinesseMiss | null = null;
    let lastClean = -1;
    let lastQueue = "";
    const setText = (k: string, v: string) => {
      if (hudCache.current[k] === v) return;
      hudCache.current[k] = v;
      const el = hudRefs.current[k];
      if (el) el.textContent = v;
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const r = rendRef.current;
      if (!r) return;
      const st = settingsRef.current;
      const s = sessRef.current;
      const w = watchRef.current;
      let view: RenderView | null = null;
      const engine = s ? s.engine : w ? w.player.engine : null;
      if (!engine) return;

      if (s) {
        const cd = s.countdownInfo(now);
        if (cd && cd.n !== lastCount) {
          lastCount = cd.n;
          sfx.countdown(cd.n === 1 ? 0 : cd.n);
        }
        s.tick(now);
      } else if (w) {
        w.update(dt);
        watchSyncT += dt;
        if (w.piece !== lastPieceSeen || watchSyncT > 0.25) {
          watchSyncT = 0;
          lastPieceSeen = w.piece;
          syncWatch();
        }
        const sc = scrubRef.current;
        if (sc) {
          if (document.activeElement !== sc) sc.value = String(w.t);
          sc.style.setProperty("--fill", `${(Number(sc.value) / Math.max(1e-6, w.end)) * 100}%`);
        }
      }

      // fx → renderer + audio
      let hardThisBatch = false;
      const p0 = engine.s.piece;
      for (const f of engine.fx) {
        r.handleFx(f, now / 1000);
        switch (f.t) {
          case "move":
            sfx.move(p0 ? (p0.x - 4) / 5 : 0);
            break;
          case "wall":
            sfx.wall(f.dir);
            break;
          case "rotate":
            sfx.rotate(f.spin);
            break;
          case "rotateFail":
            sfx.rotateFail();
            break;
          case "hold":
            sfx.hold();
            break;
          case "softdrop":
            sfx.softdrop();
            break;
          case "harddrop":
            hardThisBatch = true;
            sfx.harddrop(f.dist, p0 ? (p0.x - 4) / 5 : 0);
            break;
          case "lock":
            if (!hardThisBatch) sfx.lock();
            break;
          case "clear":
            sfx.clear(f.lines, f.spin, f.b2b, f.combo, f.pc);
            break;
          case "levelup":
            sfx.levelup();
            break;
          case "end":
            if (f.reason === "topout") sfx.topout();
            else sfx.finish();
            break;
        }
      }
      engine.fx.length = 0;

      // session events
      if (s) {
        let coachChanged = false;
        let finesseChanged = false;
        for (const ev of s.events) {
          if (ev.t === "finesse") {
            r.wrong(ev.miss.cells);
            sfx.coachWrong();
            finesseChanged = true;
          } else if (ev.t === "wrong") {
            r.wrong(ev.cells);
            sfx.coachWrong();
            const c = s.coach!;
            const auto = st.coachAutoHint;
            if (auto > 0 && (c.misses.get(ev.index) ?? 0) >= auto) s.revealHint();
            coachChanged = true;
          } else if (ev.t === "timeout") {
            sfx.coachWrong();
            const c = s.coach!;
            const auto = st.coachAutoHint;
            if (auto > 0 && (c.misses.get(ev.index) ?? 0) >= auto) s.revealHint();
            coachChanged = true;
          } else if (ev.t === "right") {
            r.good(ev.cells);
            sfx.coachRight();
            coachChanged = true;
          } else if (ev.t === "undo") {
            sfx.undo();
            coachChanged = true;
            setResult(null);
          } else if (ev.t === "burst") {
            coachChanged = true;
          } else if (ev.t === "end") {
            if (drillRunRef.current) completeDrill(s);
            else void finish(s);
          }
        }
        s.events.length = 0;
        if (s.finesse && (finesseChanged || s.finesseMiss !== lastMiss || s.engine.s.stats.perfectPieces !== lastClean)) {
          lastMiss = s.finesseMiss;
          lastClean = s.engine.s.stats.perfectPieces;
          setFinesseUi({ miss: s.finesseMiss, resets: s.finesseResets, clean: lastClean });
        }
        if (coachChanged && !s.coach) syncCoach();
        if (s.coach && (coachChanged || s.globalPiece !== lastPieceSeen)) {
          lastPieceSeen = s.globalPiece;
          syncCoach();
        }
        if (drillRunRef.current && s.coach && s.globalPiece >= s.coach.endPiece) completeDrill(s);
      }

      // view
      const es = engine.s;
      const grounded = es.piece ? engine.dropDistance() === 0 : false;
      let hint: HintGhost | null = null;
      let hintStrong = false;
      if (s?.coach) {
        const exp = s.expectedNow();
        if (exp && (s.coach.hintVisible || st.coachGhost)) {
          hintStrong = s.coach.hintVisible;
          const needsHold = es.piece && es.piece.type !== exp.type;
          hint = { type: exp.type, x: exp.x, y: exp.y, rot: exp.rot, label: hintStrong ? (needsHold ? "HOLD FIRST" : "PRO") : undefined };
        }
      }
      if (s?.finesseMiss && !hintStrong) {
        const m = s.finesseMiss;
        hint = { type: m.type, x: m.x, y: m.y, rot: m.rot, label: "REDO" };
        hintStrong = true;
      }
      let reviewOverlay: ReviewOverlay | null = null;
      if (w) {
        const rv = reviewRef.current;
        if (rv.open && rv.state.status === "ready") {
          const rvw = rv.state.review;
          const k = w.piece;
          // look-ahead plan, computed off the frame (≈40 ms) and cached per piece
          let plan: PlanStep[] = [];
          const first = planFirst(rvw, k, rv.better);
          if (first) {
            const key = `${k}:${first.id}`;
            const cache = planCache.current;
            if (cache.has(key)) plan = cache.get(key) ?? [];
            else {
              cache.set(key, null);
              setTimeout(() => {
                const ww = watchRef.current;
                if (!ww || ww.piece !== k) {
                  cache.delete(key);
                  return;
                }
                const snap = ww.src.analysis.pieceSnaps[k];
                const em = rvw.engine[k];
                try {
                  cache.set(
                    key,
                    planAfter(
                      snap.board,
                      { current: snap.piece?.type ?? em.type, hold: snap.hold, queue: snap.queue },
                      { cells: first.cells, hold: first.hold },
                      { well: em.well, mode: ww.src.rep.mode, allow180: ww.src.rep.opts.allow180 }
                    )
                  );
                } catch {
                  cache.set(key, []);
                }
              }, 50);
            }
            const steps = cache.get(key) ?? null;
            if (steps && (lastPlanKey !== key)) {
              lastPlanKey = key;
              setPlanUi({ k, first: first.type, steps });
            }
          }
          reviewOverlay = buildOverlay(rvw, k, rv.better, rv.plan ? plan : []);
        } else if (watchHintRef.current) {
          const exp = w.src.analysis.placements[w.piece];
          if (exp) hint = { type: exp.type, x: exp.x, y: exp.y, rot: exp.rot };
        }
      }
      const cd = s?.countdownInfo(now) ?? null;
      const inCountdown = !!s && s.phase === "countdown";
      view = {
        board: es.board,
        // while reviewing, the piece hovering at spawn only gets in the way of the annotations;
        // during the countdown it waits at the front of the next queue until GO
        piece: inCountdown || reviewOverlay || drillDoneRef.current ? null : es.piece,
        ghostY: engine.ghostY(),
        hold: es.hold,
        holdLocked: es.holdLocked,
        next: (inCountdown && es.piece ? [es.piece.type, ...es.queue] : es.queue).slice(0, engine.opts.nextCount),
        lockProgress: grounded ? Math.min(1, es.lockTimer / engine.opts.lockDelay) : 0,
        hint,
        hintStrong,
        dim: es.over ? 1 : 0,
        countdown: cd ? { text: cd.text, p: cd.p } : null,
        showGhost: true,
        finishRows: engine.opts.mode === "40l" && !drillRunRef.current ? engine.opts.objectiveLines - es.stats.lines : null,
        review: reviewOverlay,
      };
      r.draw(view, now / 1000, dt);
      if (mobileRef.current) {
        const qk = `${es.hold}|${es.holdLocked}|${view.next.join("")}`;
        if (qk !== lastQueue) {
          lastQueue = qk;
          setQueue({ hold: es.hold, locked: es.holdLocked, next: view.next.slice(0, 5) });
        }
      }
      const hs = hudShakeRef.current;
      if (hs) hs.style.transform = `translate3d(${r.bump.x.toFixed(2)}px, ${r.bump.y.toFixed(2)}px, 0)`;

      // HUD (burst mode times only the kept bursts; Blitz keeps the engine clock that ends the game)
      const t = s?.burst && engine.opts.mode !== "blitz" ? s.burstFrames : es.over ? es.overTime : es.time;
      // a drill starts mid-game: count only what was played in this situation
      const base = drillRunRef.current && s ? s.undoStack[0]?.stats : null;
      const stt = base
        ? {
            ...es.stats,
            pieces: es.stats.pieces - base.pieces,
            lines: es.stats.lines - base.lines,
            score: es.stats.score - base.score,
            inputs: es.stats.inputs - base.inputs,
            perfectPieces: es.stats.perfectPieces - base.perfectPieces,
            finesseFaults: es.stats.finesseFaults - base.finesseFaults,
          }
        : es.stats;
      const secs = (t * MS) / 1000;
      const md = engine.opts.mode;
      if (md === "blitz") {
        const rem = Math.max(0, engine.opts.timeLimit - t) * MS;
        const [a, b] = splitTime(rem);
        setText("time", a);
        setText("timems", b);
        setText("score", stt.score.toLocaleString());
        setText("level", String(stt.level));
      } else {
        const [a, b] = splitTime(t * MS);
        setText("time", a);
        setText("timems", b);
        setText("score", stt.score.toLocaleString());
      }
      setText("lines", md === "40l" && !base ? `${Math.min(40, stt.lines)}/40` : String(stt.lines));
      setText("pieces", String(stt.pieces));
      setText("pps", secs > 0.05 ? (stt.pieces / secs).toFixed(2) : "0.00");
      // Watch: read input stats from the analysed placements (a synthesized replay's live engine only sees clean inputs)
      let inputs = stt.inputs,
        perfect = stt.perfectPieces,
        faults = stt.finesseFaults;
      if (w && stt.pieces > 0) {
        inputs = perfect = faults = 0;
        for (const p of w.src.analysis.placements.slice(0, stt.pieces)) {
          inputs += p.keys.length;
          if (p.faults > 0) faults += p.faults;
          else perfect++;
        }
      }
      setText("kpp", stt.pieces ? (inputs / stt.pieces).toFixed(2) : "0.00");
      setText("finesse", stt.pieces ? `${((perfect / stt.pieces) * 100).toFixed(1)}%` : "100%");
      setText("faults", `${faults} fault${faults === 1 ? "" : "s"}`);
      // pace vs source replay
      const srcA = s?.source?.analysis ?? null;
      if (srcA && s && stt.pieces > 0) {
        const pro = srcA.placements[stt.pieces - 1];
        if (pro) {
          const myT = es.over ? es.overTime : (s.engine.placements[s.engine.placements.length - 1]?.lockTime ?? t);
          const d = ((myT - pro.lockTime) * MS) / 1000;
          setText("pace", `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(2)}`);
          const el = hudRefs.current["pace"];
          if (el) el.style.color = d <= 0 ? "#9be7b0" : "#f4a3ad";
        }
      }
      // coach piece timer
      const left = s?.paceLeft() ?? null;
      if (s && left !== null) {
        setText("paceLeft", `${((left * s.paceFrames) / 60).toFixed(1)}s`);
        const bar = hudRefs.current["paceBar"];
        if (bar) {
          bar.style.width = `${left * 100}%`;
          bar.style.background = left < 0.25 ? "#f4a3ad" : left < 0.5 ? "#f5d08a" : "#9be7b0";
        }
      }
      // watch: keys overlay
      if (w) {
        const held = w.held();
        for (const k of Object.keys(keysRef.current)) {
          const el = keysRef.current[k];
          if (el) el.dataset.on = held.has(k as GameKey) ? "1" : "0";
        }
        setText("wtime", `${fmtTime(w.t * MS)} / ${fmtTime(w.end * MS)}`);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [finish, syncCoach, syncWatch, completeDrill]);

  // ---------- keyboard ----------
  useEffect(() => {
    const codeMap = () => {
      const m = new Map<string, string>();
      const keys = settingsRef.current.keys;
      for (const [action, codes] of Object.entries(keys)) for (const c of codes) m.set(c, action);
      return m;
    };
    let map = codeMap();
    let mapFor = settingsRef.current.keys;

    const down = (e: KeyboardEvent) => {
      if (settingsRef.current.keys !== mapFor) {
        mapFor = settingsRef.current.keys;
        map = codeMap();
      }
      sfx.ensure();
      const now = performance.now();
      const w = watchRef.current;
      const s = sessRef.current;
      if (e.code === "Escape") {
        e.preventDefault();
        onExit();
        return;
      }
      if (w) {
        if (e.repeat && e.code !== "ArrowLeft" && e.code !== "ArrowRight") return;
        if (e.code === "Space") {
          e.preventDefault();
          if (w.t >= w.end) w.seek(0);
          w.playing = !w.playing;
          syncWatch();
        } else if (e.code === "ArrowRight" || e.code === "ArrowLeft") {
          e.preventDefault();
          const d = e.code === "ArrowRight" ? 1 : -1;
          if (e.shiftKey) w.seek(w.t + d * 120);
          else w.seekPiece(w.piece + d);
          w.playing = false;
          syncWatch();
        } else if (e.code === "Comma" || e.code === "Period") {
          const speeds = [0.1, 0.25, 0.5, 1, 1.5, 2, 4];
          const i = speeds.indexOf(w.speed);
          w.speed = speeds[Math.max(0, Math.min(speeds.length - 1, (i < 0 ? 3 : i) + (e.code === "Period" ? 1 : -1)))];
          syncWatch();
        } else if (e.code === "KeyH") {
          watchHintRef.current = !watchHintRef.current;
          syncWatch();
        } else if (e.code === "KeyR" && LOCAL_FEATURES) {
          setReviewOpen((o) => !o);
        } else if (e.code === "KeyB") {
          setShowBetter((b) => !b);
        } else if (e.code === "KeyI") {
          setShowPlan((b) => !b);
        } else if (e.code === "KeyM") {
          const st = reviewRef.current.state;
          if (st.status !== "ready") return;
          const mv = st.review.moves;
          const bad = (i: number) => mv[i].rating === "inaccuracy" || mv[i].rating === "mistake" || mv[i].rating === "blunder";
          const d = e.shiftKey ? -1 : 1;
          for (let i = Math.min(w.piece, mv.length) + d; i >= 0 && i < mv.length; i += d)
            if (bad(i)) {
              w.seekPiece(i);
              w.playing = false;
              syncWatch();
              break;
            }
        } else if (e.code === "KeyP") {
          onNavigate({ kind: "coach", source: w.src, startPiece: w.piece });
        } else if (e.code === "Home") {
          w.seek(0);
          syncWatch();
        }
        return;
      }
      if (!s) return;
      if (drillDoneRef.current) {
        // between situations: Enter skips the wait, everything else waits for the next board
        if ((e.code === "Enter" || e.code === "NumpadEnter") && !e.repeat) {
          e.preventDefault();
          nextDrill();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
        syncCoach();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyY") {
        e.preventDefault();
        s.redo();
        syncCoach();
        return;
      }
      if (e.metaKey) return;
      const action = map.get(e.code);
      if (e.code === "KeyP" && !action && !e.repeat) {
        if (!s.paused && s.burst?.waiting && s.startBurst(now)) {
          syncCoach();
          return;
        }
        if (s.paused) s.resume(now);
        else s.pause(now);
        setPaused(s.paused);
        return;
      }
      if (s.paused && action !== "retry") return;
      if (!action) {
        if (s.coach && e.code === "KeyK" && !e.repeat) {
          s.autoPlace();
          syncCoach();
        } else if (s.coach && e.code === "KeyG" && !e.repeat) {
          setSettings({ ...settingsRef.current, coachGhost: !settingsRef.current.coachGhost });
        } else if (e.code === "KeyF" && !e.repeat) {
          setSettings({ ...settingsRef.current, finesseMode: !settingsRef.current.finesseMode });
        } else if (e.code === "KeyB" && !e.repeat && !drillRunRef.current) {
          setSettings({ ...settingsRef.current, burstMode: !settingsRef.current.burstMode });
        } else if ((e.code === "Enter" || e.code === "NumpadEnter") && !e.repeat && s.burst) {
          e.preventDefault();
          if (s.startBurst(now)) syncCoach();
        } else if (e.code === "Backspace" && !e.repeat && s.burst) {
          e.preventDefault();
          if (s.redoBurst()) syncCoach();
        }
        return;
      }
      e.preventDefault();
      if (e.repeat) return;
      if (action === "retry") {
        restart();
        return;
      }
      if (action === "hint") {
        if (s.coach) {
          if (s.coach.hintVisible) s.coach.hintVisible = false;
          else {
            s.revealHint();
            sfx.hint();
          }
          syncCoach();
        }
        return;
      }
      s.keyDown(action as GameKey, now);
    };
    const up = (e: KeyboardEvent) => {
      const s = sessRef.current;
      if (!s) return;
      const action = map.get(e.code);
      if (!action || action === "retry" || action === "hint") return;
      e.preventDefault();
      s.keyUp(action as GameKey, performance.now());
    };
    const blur = () => {
      const s = sessRef.current;
      if (s && !s.paused && s.phase !== "ended") {
        s.pause(performance.now());
        setPaused(true);
      }
      const w = watchRef.current;
      if (w?.playing) {
        w.playing = false;
        syncWatch();
      }
    };
    const vis = () => {
      if (document.hidden) blur();
    };
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [onExit, onNavigate, restart, setSettings, syncCoach, syncWatch, nextDrill]);

  // ---------- HUD rows ----------
  const rows = useMemo(() => {
    const r: { k: string; label: string; sub?: string }[] = [];
    if (mode === "blitz") {
      r.push({ k: "score", label: "Score" }, { k: "level", label: "Level" }, { k: "lines", label: "Lines" });
    } else {
      r.push({ k: "lines", label: "Lines" });
      if (mode === "zen") r.push({ k: "score", label: "Score" });
    }
    r.push({ k: "pieces", label: "Pieces", sub: "pps" }, { k: "kpp", label: "KPP" }, { k: "finesse", label: "Finesse" });
    return r;
  }, [mode]);

  const k = settings.keys;
  const kb = (a: keyof Settings["keys"]) => (k[a]?.[0] ? prettyCode(k[a][0]) : "—");
  const sideX = NEXT.x + NEXT.w + 16;
  const sideW = LW - sideX - 10;

  const startBurst = () => {
    if (sessRef.current?.startBurst(performance.now())) syncCoach();
  };
  const redoBurst = () => {
    if (sessRef.current?.redoBurst()) syncCoach();
  };
  const pauseGame = () => {
    const s = sessRef.current;
    if (!s || s.phase === "ended") return;
    s.pause(performance.now());
    setPaused(true);
  };
  const resumeGame = () => {
    const s = sessRef.current;
    if (!s) return;
    s.resume(performance.now());
    setPaused(s.paused);
  };
  const watchCtl = {
    toggle: () => {
      const w = watchRef.current!;
      if (w.t >= w.end) w.seek(0);
      w.playing = !w.playing;
      syncWatch();
    },
    step: (d: number) => {
      const w = watchRef.current!;
      w.seekPiece(w.piece + d);
      w.playing = false;
      syncWatch();
    },
    seek: (t: number) => {
      watchRef.current!.seek(t);
      syncWatch();
    },
    speed: (v: number) => {
      watchRef.current!.speed = v;
      syncWatch();
    },
  };
  const toggleHint = () => {
    const s = sessRef.current;
    if (!s?.coach) return;
    if (s.coach.hintVisible) s.coach.hintVisible = false;
    else {
      s.revealHint();
      sfx.hint();
    }
    syncCoach();
  };
  const results = result && (
    <Results
      r={result}
      mobile={mobile}
      onRetry={restart}
      onMenu={onExit}
      onWatch={result.savedId ? () => onWatchSaved(result.savedId!) : null}
      onReview={result.savedId && LOCAL_FEATURES ? () => onReviewSaved(result.savedId!) : null}
      onPractice={config.kind === "coach" ? (k: number) => onNavigate({ kind: "coach", source: config.source, startPiece: k }) : null}
      retryKey={kb("retry")}
    />
  );

  // ================= mobile =================
  if (mobile) {
    const modeLabel = isDrill
      ? `Drill · ${drillUi?.well ?? ""}`
      : `${mode === "40l" ? "40L" : mode}${config.kind === "coach" ? " · Coach" : isWatch ? " · Replay" : src ? " · Seed" : ""}`;
    const fm = finesseUi?.miss ?? null;
    return (
      <div
        className="touch-game fixed inset-0 flex flex-col overflow-hidden"
        style={{ paddingTop: "max(env(safe-area-inset-top), 8px)", paddingBottom: "max(env(safe-area-inset-bottom), 8px)" }}
      >
        {/* top bar: pause · hold · time/stats · next */}
        <div className="flex shrink-0 items-stretch gap-1.5 px-2 pb-2">
          <button
            className="panel flex w-10 shrink-0 flex-col items-center justify-center gap-1 text-ink/80 active:bg-white/10"
            onClick={isWatch ? onExit : pauseGame}
            aria-label={isWatch ? "Back" : "Pause"}
          >
            {isWatch ? (
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M15 18l-6-6 6-6" />
              </svg>
            ) : (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <rect x="5" y="4" width="5" height="16" rx="1.2" />
                <rect x="14" y="4" width="5" height="16" rx="1.2" />
              </svg>
            )}
          </button>
          <MobilePieceBox label="Hold" type={queue.hold} gray={queue.locked} />
          <div className="panel flex min-w-0 flex-1 flex-col justify-center px-2.5 py-1">
            <div className="flex items-baseline justify-between gap-1">
              <span className="label truncate !text-[9px] !tracking-[0.14em]">{modeLabel}</span>
              {!isWatch && (finesseUi || burstUi) && (
                <span className="label !text-[9px] !text-accent">{[finesseUi && "Finesse", burstUi && "Burst"].filter(Boolean).join(" · ")}</span>
              )}
            </div>
            <div className="num whitespace-nowrap text-[22px] leading-[1.05] text-white">
              <span ref={(el: HTMLSpanElement | null) => void (hudRefs.current["time"] = el)}>0:00</span>
              <span ref={(el: HTMLSpanElement | null) => void (hudRefs.current["timems"] = el)} className="text-[13px] text-white/55">
                .000
              </span>
            </div>
            <div className="num flex items-baseline gap-2 whitespace-nowrap text-[11px] text-dim">
              {mode === "blitz" ? (
                <span>
                  <span className="text-ink" ref={(el: HTMLSpanElement | null) => void (hudRefs.current["score"] = el)}>0</span> · L<span ref={(el: HTMLSpanElement | null) => void (hudRefs.current["level"] = el)}>1</span>
                </span>
              ) : (
                <span>
                  <span className="text-ink" ref={(el: HTMLSpanElement | null) => void (hudRefs.current["lines"] = el)}>0</span> ln
                </span>
              )}
              <span>
                <span className="text-ink" ref={(el: HTMLSpanElement | null) => void (hudRefs.current["pps"] = el)}>0.00</span> pps
              </span>
              {src && !isWatch && !isDrill && <span ref={(el: HTMLSpanElement | null) => void (hudRefs.current["pace"] = el)}>—</span>}
            </div>
          </div>
          <MobilePieceBox label="Next" type={queue.next[0] ?? null} />
          <div className="panel grid w-[46px] shrink-0 grid-cols-1 place-items-center py-1">
            {queue.next.slice(1, 5).map((t, i) => (
              <span key={i} className="flex h-[11px] items-center" style={{ opacity: 1 - i * 0.12 }}>
                <MiniPiece type={t} size={5} />
              </span>
            ))}
          </div>
        </div>

        {/* board: as wide as the screen allows */}
        <div ref={slotRef} className="relative min-h-0 flex-1">
          <div
            className="absolute left-1/2 top-1/2"
            style={{ width: BOARD_CROP.w * scale, height: BOARD_CROP.h * scale, transform: "translate(-50%, -50%)" }}
          >
            <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
          </div>
          {!isWatch && <div ref={touchRef} className="absolute inset-0" style={{ touchAction: "none" }} />}
          {burstUi?.waiting && !paused && !result && (
            <div className="pointer-events-none absolute inset-x-0 top-[28%] flex justify-center gap-2">
              {burstUi.canRedo && (
                <button className="btn pointer-events-auto h-10 px-4" onClick={redoBurst}>
                  Redo
                </button>
              )}
              <button className="btn btn-primary pointer-events-auto h-10 px-6" onClick={startBurst}>
                Go
              </button>
            </div>
          )}
        </div>

        {/* mode strip */}
        {(config.kind === "coach" || isDrill) && coachUi && (
          <div className="mx-2 mt-2 flex shrink-0 items-center gap-2">
            <div className="panel num flex flex-1 items-center justify-between gap-2 px-3 py-2 text-xs">
              <span className="text-dim">
                {isDrill && drillUi
                  ? `#${drillUi.number} · ${Math.min(coachUi.piece - coachUi.startPiece + 1, drillUi.len)}/${drillUi.len}`
                  : `${Math.min(coachUi.piece + 1, coachUi.total)}/${coachUi.total}`}
              </span>
              <span
                className={
                  drillUi?.done ? (drillUi.last?.clean ? "text-emerald-300" : "text-rose-300") : coachUi.missesHere ? "text-rose-300" : coachUi.needsHold && coachUi.hintVisible ? "text-accent" : "text-dim"
                }
              >
                {drillUi?.done
                  ? drillOutcome(drillUi)
                  : coachUi.done
                    ? "free play"
                    : coachUi.missesHere
                      ? `missed ×${coachUi.missesHere}`
                      : coachUi.needsHold && coachUi.hintVisible
                        ? "hold first"
                        : isDrill && drillUi
                          ? `clean ${drillUi.stats.clean}/${drillUi.stats.done}`
                          : `streak ${coachUi.streak}`}
              </span>
              {coachUi.expType && <MiniPiece type={coachUi.expType} size={7} />}
            </div>
            {!coachUi.done && (
              <>
                <button className="btn btn-sm h-9" onClick={toggleHint}>
                  {coachUi.hintVisible ? "Hide" : "Hint"}
                </button>
                <button
                  className="btn btn-sm h-9"
                  onClick={() => {
                    sessRef.current?.autoPlace();
                    syncCoach();
                  }}
                >
                  Place
                </button>
              </>
            )}
          </div>
        )}
        {(config.kind === "coach" || isDrill) && coachUi && !coachUi.done && settings.coachPace > 0 && (
          <div className="mx-2 mt-1.5 flex shrink-0 items-center gap-2 text-[11px]">
            <div className="h-[3px] flex-1 bg-white/10">
              <span className="block h-full" ref={(el: HTMLSpanElement | null) => void (hudRefs.current["paceBar"] = el)} />
            </div>
            <span className="num w-9 text-right text-ink" ref={(el: HTMLSpanElement | null) => void (hudRefs.current["paceLeft"] = el)} />
            <span className={`num ${coachUi.timeouts ? "text-rose-300" : "text-dim"}`}>{coachUi.timeouts}×</span>
          </div>
        )}
        {finesseUi && !isWatch && config.kind !== "coach" && !isDrill && (
          <div className={`panel mx-2 mt-2 flex shrink-0 items-center justify-between gap-2 px-3 py-2 text-xs ${fm ? "bg-rose-500/[0.1]" : ""}`}>
            <span className={fm ? "text-rose-300" : "text-dim"}>
              {fm ? (fm.inputs > fm.optimal ? `${fm.inputs} moves, needs ${fm.optimal}. Try again.` : "No soft drop needed. Try again.") : "Finesse: fewest moves per piece"}
            </span>
            <span className="num text-dim">
              {finesseUi.resets} reset{finesseUi.resets === 1 ? "" : "s"}
            </span>
          </div>
        )}
        {isWatch && watchUi && (
          <div className="panel mx-2 mt-2 flex shrink-0 flex-col gap-2 px-3 py-2.5">
            <input
              ref={scrubRef}
              type="range"
              className="slider"
              min={0}
              max={watchUi.end}
              step={0.1}
              defaultValue={0}
              onInput={(e) => watchCtl.seek(Number((e.target as HTMLInputElement).value))}
            />
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                <button className="btn btn-sm btn-ghost h-9 w-9" onClick={() => watchCtl.step(-1)} aria-label="Previous piece">
                  ◀
                </button>
                <button className="btn btn-sm h-9 w-12" onClick={watchCtl.toggle} aria-label="Play or pause">
                  {watchUi.playing ? "❚❚" : "▶"}
                </button>
                <button className="btn btn-sm btn-ghost h-9 w-9" onClick={() => watchCtl.step(1)} aria-label="Next piece">
                  ▶
                </button>
                <button
                  className="btn btn-sm btn-ghost num h-9"
                  onClick={() => {
                    const sp = [0.5, 1, 2, 4];
                    watchCtl.speed(sp[(sp.indexOf(watchUi.speed) + 1) % sp.length] ?? 1);
                  }}
                >
                  {watchUi.speed}×
                </button>
              </div>
              <button
                className="btn btn-sm h-9"
                onClick={() => {
                  const w = watchRef.current!;
                  onNavigate({ kind: "coach", source: w.src, startPiece: w.piece });
                }}
              >
                Coach here
              </button>
            </div>
          </div>
        )}

        {/* pause sheet */}
        {paused && !result && !isWatch && (
          <div className="anim-fade absolute inset-0 z-10 flex items-center justify-center bg-black/55 p-6 backdrop-blur-[2px]">
            <div className="panel anim-in flex w-full max-w-[300px] flex-col gap-2 !bg-[rgba(13,14,19,0.97)] p-4">
              <div className="label mb-1 text-center">Paused</div>
              <button className="btn btn-primary h-12 justify-center text-base" onClick={resumeGame}>
                Resume
              </button>
              <button className="btn h-11 justify-center" onClick={restart}>
                Restart
              </button>
              <button className="btn h-11 justify-between" onClick={() => setSettings({ ...settings, finesseMode: !settings.finesseMode })}>
                Finesse mode
                <span className={`h-3 w-3 rounded-[2px] border ${finesseUi ? "border-ink bg-ink" : "border-white/30"}`} />
              </button>
              <button className="btn h-11 justify-between" onClick={() => setSettings({ ...settings, burstMode: !settings.burstMode })}>
                Burst mode
                <span className={`h-3 w-3 rounded-[2px] border ${burstUi ? "border-ink bg-ink" : "border-white/30"}`} />
              </button>
              <button className="btn h-11 justify-center" onClick={onOpenSettings}>
                Settings
              </button>
              <button className="btn btn-ghost h-11 justify-center" onClick={onExit}>
                Quit to menu
              </button>
            </div>
          </div>
        )}

        {results}
      </div>
    );
  }

  // ================= desktop =================
  return (
    <div className="fixed inset-0 overflow-hidden">
      <div
        ref={stageRef}
        className="absolute left-1/2 top-1/2"
        style={{ width: reviewWide ? REVIEW_STAGE_W : LW, height: LH, transform: `translate(-50%, -50%) scale(${scale})`, transformOrigin: "center" }}
      >
        <canvas ref={canvasRef} className="absolute left-0 top-0" style={{ width: LW, height: LH }} />

        {/* HUD moves with the board's bump/shake */}
        <div ref={hudShakeRef} className="absolute inset-0 will-change-transform">

        {/* top-left */}
        <div className="panel absolute flex items-center whitespace-nowrap text-xs" style={{ left: HOLD.x + HOLD.w, top: BY - 44, transform: "translateX(-100%)" }}>
          <button className="flex items-center gap-2 border-r border-line px-2.5 py-1.5 text-dim hover:text-ink" onClick={onExit} title="Menu (Esc)">
            <Logo size={18} />
            Esc
          </button>
          <span className="px-2.5 py-1.5">
            <span className="label !text-[10px] !text-ink">
              {isDrill ? "Drill" : mode === "40l" ? "40L" : mode}
              {isDrill ? ` · ${drillUi?.well ?? ""}` : config.kind === "coach" ? " · Coach" : config.kind === "watch" ? " · Replay" : src ? " · Seed" : ""}
              {finesseUi && !isWatch ? " · Finesse" : ""}
              {burstUi && !isWatch ? " · Burst" : ""}
            </span>
            {src && <span className="ml-2 text-dim">{src.rep.meta.username}</span>}
          </span>
          <button
            className="flex items-center gap-1.5 border-l border-line px-2.5 py-1.5 text-dim hover:text-ink"
            onClick={(e) => {
              onCycleBackground();
              (e.currentTarget as HTMLButtonElement).blur(); // keep Space/Enter for the game
            }}
            title="Next background"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
            {bgLabel}
          </button>
        </div>

        {paused && (
          <div className="anim-fade absolute flex justify-center" style={{ left: BX, width: BW, top: BY + BH + 14 }}>
            <span className="panel px-3 py-1.5 text-xs">
              <span className="label !text-[10px] !text-ink">Paused</span>
              <span className="ml-2 text-dim">
                press <span className="kbd">P</span> to resume
              </span>
            </span>
          </div>
        )}

        {/* stats */}
        <div className="panel absolute px-3.5 py-3" style={{ left: HOLD.x, width: HOLD.w, bottom: LH - (BY + BH) }}>
          <div className="flex flex-col gap-1.5">
            {rows.map((row) => (
              <div key={row.k} className="flex items-baseline justify-between gap-2">
                <span className="label !text-[10px]">{row.label}</span>
                <span className="num text-[15px] text-ink">
                  <span ref={(el: HTMLSpanElement | null) => void (hudRefs.current[row.k] = el)}>0</span>
                  {row.sub === "pps" && (
                    <span className="ml-1.5 text-[11px] text-dim">
                      <span ref={(el: HTMLSpanElement | null) => void (hudRefs.current["pps"] = el)} />
                      /s
                    </span>
                  )}
                </span>
              </div>
            ))}
            {src && config.kind !== "watch" && !isDrill && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="label !text-[10px]">vs pro</span>
                <span className="num text-[15px]" ref={(el: HTMLSpanElement | null) => void (hudRefs.current["pace"] = el)}>
                  —
                </span>
              </div>
            )}
          </div>
          <div className="mt-3 border-t border-line pt-2.5">
            <div className="label !text-[10px]">{mode === "blitz" ? "Remaining" : "Time"}</div>
            <div className="num whitespace-nowrap text-[32px] leading-none text-white">
              <span ref={(el: HTMLSpanElement | null) => void (hudRefs.current["time"] = el)}>0:00</span>
              <span ref={(el: HTMLSpanElement | null) => void (hudRefs.current["timems"] = el)} className="text-[17px] text-white/60">
                .000
              </span>
            </div>
          </div>
        </div>

        {(config.kind === "coach" || isDrill) && coachUi && (
          <CoachPanel
            ui={coachUi}
            drill={drillUi}
            onNextDrill={nextDrill}
            settings={settings}
            x={sideX}
            w={sideW}
            hintKey={kb("hint")}
            bindHud={(k) => (el) => void (hudRefs.current[k] = el)}
            onHint={() => {
              const s = sessRef.current;
              if (!s?.coach) return;
              if (s.coach.hintVisible) s.coach.hintVisible = false;
              else {
                s.revealHint();
                sfx.hint();
              }
              syncCoach();
            }}
            onAuto={() => {
              sessRef.current?.autoPlace();
              syncCoach();
            }}
            onGhost={() => setSettings({ ...settings, coachGhost: !settings.coachGhost })}
          />
        )}

        {!isWatch && (
          <div className="absolute flex flex-col gap-2" style={{ left: sideX, bottom: LH - (BY + BH), width: sideW }}>
            {!isDrill && (
              <ModeToggle label="Burst mode" hotkey="B" on={!!burstUi} onToggle={() => setSettings({ ...settings, burstMode: !settings.burstMode })} />
            )}
            <FinessePanel ui={finesseUi} onToggle={() => setSettings({ ...settings, finesseMode: !settings.finesseMode })} />
          </div>
        )}

        {isWatch && watchUi && (
          <>
            <WatchPanel
              ui={watchUi}
              keysRef={keysRef}
              x={HOLD.x}
              top={HOLD.y + HOLD.h + 12}
              w={HOLD.w}
              onToggleHint={() => {
                watchHintRef.current = !watchHintRef.current;
                syncWatch();
              }}
              onPractice={() => {
                const w = watchRef.current!;
                onNavigate({ kind: "coach", source: w.src, startPiece: w.piece });
              }}
              reviewOpen={reviewOpen}
              reviewReady={review.status === "ready"}
              onReview={() => {
                if (reviewOpen) setReviewOpen(false);
                else if (review.status === "idle" && config.kind === "watch" && config.source.ref.kind === "game") void startReview();
                else setReviewOpen(true);
              }}
            />
            <WatchControls
              ui={watchUi}
              scrubRef={scrubRef}
              timeRef={(el: HTMLSpanElement | null) => void (hudRefs.current["wtime"] = el)}
              ctl={{
                toggle: () => {
                  const w = watchRef.current!;
                  if (w.t >= w.end) w.seek(0);
                  w.playing = !w.playing;
                  syncWatch();
                },
                step: (d: number) => {
                  const w = watchRef.current!;
                  w.seekPiece(w.piece + d);
                  w.playing = false;
                  syncWatch();
                },
                seek: (t: number) => {
                  watchRef.current!.seek(t);
                  syncWatch();
                },
                speed: (v: number) => {
                  watchRef.current!.speed = v;
                  syncWatch();
                },
              }}
            />
          </>
        )}

        </div>

        {isWatch && reviewOpen && (
          <ReviewPanel
            state={review}
            piece={watchUi?.piece ?? 0}
            own={config.kind === "watch" && config.source.ref.kind === "game"}
            showBetter={showBetter}
            onToggleBetter={() => setShowBetter((b) => !b)}
            showPlan={showPlan}
            onTogglePlan={() => setShowPlan((b) => !b)}
            plan={planUi && planUi.k === (watchUi?.piece ?? -1) ? planUi : null}
            onSeek={seekReview}
            onAnalyze={() => void startReview()}
            onCancel={() => reviewAbort.current?.abort()}
            onClose={() => setReviewOpen(false)}
            style={{ left: REVIEW_X, top: BY - 44, width: REVIEW_PW, height: BH + 44 + 14 + 64 }}
          />
        )}

        {results}
      </div>
    </div>
  );
}

// ---------------- mobile hold / next box ----------------
function MobilePieceBox({ label, type, gray = false }: { label: string; type: PieceType | null; gray?: boolean }) {
  return (
    <div className="panel flex w-[54px] shrink-0 flex-col items-center px-1 pb-1 pt-1">
      <span className="label !text-[8px] !tracking-[0.16em]">{label}</span>
      <div className="flex flex-1 items-center justify-center" style={{ opacity: gray ? 0.45 : 1 }}>
        {type && <MiniPiece type={type} size={type === "i" ? 10 : 11} gray={gray} />}
      </div>
    </div>
  );
}

// ---------------- mode toggle ----------------
function ModeToggle({ label, hotkey, on, onToggle }: { label: string; hotkey: string; on: boolean; onToggle: () => void }) {
  return (
    <button
      className="panel flex items-center justify-between px-3.5 py-2.5 text-xs text-dim hover:text-ink"
      onClick={(e) => {
        onToggle();
        e.currentTarget.blur(); // keep Space/Enter for the game
      }}
    >
      <span>
        {label} <span className="kbd ml-1">{hotkey}</span>
      </span>
      <span className={`h-2.5 w-2.5 rounded-[2px] border ${on ? "border-ink bg-ink" : "border-white/30"}`} />
    </button>
  );
}

// ---------------- finesse panel ----------------
function FinessePanel({
  ui,
  onToggle,
}: {
  ui: { miss: FinesseMiss | null; resets: number; clean: number } | null;
  onToggle: () => void;
}) {
  const m = ui?.miss ?? null;
  const keys = (path: Action[]) => (
    <>
      {path.map((a, i) => (
        <span key={i} className="kbd">
          {ACTION_LABEL[a]}
        </span>
      ))}
      <span className="kbd">⤓</span>
    </>
  );
  return (
    <div className="panel flex flex-col">
      {ui && (
        <div className={`px-3.5 py-3 ${m ? "bg-rose-500/[0.08]" : ""}`}>
          <div className="flex items-baseline justify-between">
            <span className="label">Finesse</span>
            <span className="num text-xs text-dim">
              {ui.resets} reset{ui.resets === 1 ? "" : "s"}
            </span>
          </div>
          {m ? (
            <div className="anim-fade mt-2.5 space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-rose-300">
                  {m.inputs > m.optimal ? `${m.inputs} keys, needs ${m.optimal}` : "No soft drop needed"}
                </span>
                <MiniPiece type={m.type} size={9} />
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <span className="w-9 text-dim">you</span>
                {m.pressed.filter((k) => k !== "hardDrop").length === 0 ? (
                  <span className="text-dim">—</span>
                ) : (
                  m.pressed
                    .filter((k) => k !== "hardDrop")
                    .map((k, i) => (
                      <span key={i} className={`kbd ${k === "softDrop" ? "!text-rose-300" : ""}`}>
                        {keyLabel(k)}
                      </span>
                    ))
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <span className="w-9 text-accent">do</span>
                {keys(m.path)}
              </div>
              {m.path180 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="w-9 text-dim">or</span>
                  {keys(m.path180)}
                </div>
              )}
              {m.path.some((a) => a === "DL" || a === "DR") && <div className="text-[11px] text-dim">⇤ ⇥ = hold to the wall (DAS)</div>}
            </div>
          ) : (
            <div className="mt-2 text-xs text-dim">Use the fewest keys. Extra presses reset the piece.</div>
          )}
        </div>
      )}
      <button className={`flex items-center justify-between px-3.5 py-2.5 text-xs text-dim hover:text-ink ${ui ? "border-t border-line" : ""}`} onClick={(e) => {
        onToggle();
        (e.currentTarget as HTMLButtonElement).blur();
      }}>
        <span>
          Finesse mode <span className="kbd ml-1">F</span>
        </span>
        <span className={`h-2.5 w-2.5 rounded-[2px] border ${ui ? "border-ink bg-ink" : "border-white/30"}`} />
      </button>
    </div>
  );
}

// ---------------- coach panel ----------------
function drillOutcome(d: DrillUi): string {
  const l = d.last;
  if (!l) return "";
  if (l.clean) return "Perfect";
  const parts = [l.misses ? `${l.misses} miss${l.misses === 1 ? "" : "es"}` : "", l.hinted ? `${l.hinted} hint${l.hinted === 1 ? "" : "s"}` : ""].filter(Boolean);
  return parts.join(", ") + (l.repeat ? " · comes back soon" : "");
}

function CoachPanel({
  ui,
  drill = null,
  onNextDrill,
  settings,
  x,
  w,
  hintKey,
  onHint,
  onAuto,
  onGhost,
  bindHud,
}: {
  ui: CoachUi;
  drill?: DrillUi | null;
  onNextDrill?: () => void;
  settings: Settings;
  x: number;
  w: number;
  hintKey: string;
  bindHud: (k: string) => (el: HTMLSpanElement | null) => void;
  onHint: () => void;
  onAuto: () => void;
  onGhost: () => void;
}) {
  const acc = ui.judged ? Math.round((ui.firstTry / ui.judged) * 100) : null;
  const ds = drill?.stats;
  const dAcc = ds && ds.judged ? Math.round((ds.firstTry / ds.judged) * 100) : null;
  const dPiece = drill ? Math.min(ui.piece - ui.startPiece, drill.len) : 0;
  return (
    <div className="panel absolute flex flex-col" style={{ left: x, top: BY, width: w }}>
      {drill && ds ? (
        <>
          <div className="flex items-baseline justify-between px-3.5 pt-3">
            <span className="label">Situation #{drill.number}</span>
            <span className="truncate pl-2 text-xs text-dim">{drill.pro}</span>
          </div>
          <div className="mx-3.5 mt-2 flex gap-1">
            {Array.from({ length: drill.len }, (_, i) => (
              <div key={i} className={`h-[3px] flex-1 transition-colors duration-200 ${i < dPiece ? "bg-ink" : "bg-white/10"}`} />
            ))}
          </div>
          <div className="grid grid-cols-3 px-3.5 py-3">
            <div>
              <div className="label !text-[10px]">Clean</div>
              <div className="num text-xl">
                {ds.clean}
                <span className="text-xs text-dim">/{ds.done}</span>
              </div>
            </div>
            <div>
              <div className="label !text-[10px]">Streak</div>
              <div className="num text-xl">{ds.streak}</div>
            </div>
            <div>
              <div className="label !text-[10px]">Pieces</div>
              <div className="num text-xl">{dAcc === null ? "—" : `${dAcc}%`}</div>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-baseline justify-between px-3.5 pt-3">
            <span className="label">Coach</span>
            <span className="num text-xs text-dim">
              {Math.min(ui.piece + 1, ui.total)}/{ui.total}
            </span>
          </div>
          <div className="mx-3.5 mt-2 h-[2px] bg-white/10">
            <div className="h-full bg-ink transition-all duration-300" style={{ width: `${(Math.min(ui.piece, ui.total) / Math.max(1, ui.total)) * 100}%` }} />
          </div>
          <div className="grid grid-cols-2 px-3.5 py-3">
            <div>
              <div className="label !text-[10px]">First try</div>
              <div className="num text-xl">{acc === null ? "—" : `${acc}%`}</div>
            </div>
            <div>
              <div className="label !text-[10px]">Streak</div>
              <div className="num text-xl">{ui.streak}</div>
            </div>
          </div>
        </>
      )}

      <div
        className={`border-t border-line px-3.5 py-3 ${
          drill?.done ? (drill.last?.clean ? "bg-emerald-500/[0.1]" : "bg-rose-500/[0.08]") : ui.missesHere ? "bg-rose-500/[0.08]" : ""
        }`}
      >
        {drill?.done ? (
          <div className="anim-fade flex items-center justify-between gap-2 text-xs">
            <span className={drill.last?.clean ? "text-emerald-300" : "text-rose-300"}>{drillOutcome(drill)}</span>
            <button className="btn btn-sm" onClick={onNextDrill}>
              Next <span className="kbd">Enter</span>
            </button>
          </div>
        ) : ui.done ? (
          <div className="text-xs text-dim">Past the end of the replay. Keep playing freely.</div>
        ) : (
          <>
            <div className="flex items-center justify-between text-xs">
              <span className={ui.missesHere ? "text-rose-300" : "text-dim"}>
                {ui.missesHere ? `Missed ×${ui.missesHere}` : "Next placement"}
              </span>
              {ui.expType && <MiniPiece type={ui.expType} size={9} />}
            </div>
            {ui.hintVisible && (
              <div className="anim-fade mt-2.5 space-y-1.5 text-xs">
                {ui.needsHold && <div className="text-accent">Hold first</div>}
                {settings.coachKeys && ui.path && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="w-12 text-dim">fastest</span>
                    {ui.needsHold && <span className="kbd">H</span>}
                    {ui.path.map((a, i) => (
                      <span key={i} className="kbd">
                        {ACTION_LABEL[a]}
                      </span>
                    ))}
                    <span className="kbd">⤓</span>
                  </div>
                )}
                {ui.proKeys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="w-12 text-dim">pro</span>
                    {ui.proKeys.map((k, i) => (
                      <span key={i} className="kbd">
                        {keyLabel(k)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="mt-3 flex gap-1.5">
              <button className="btn btn-sm flex-1" onClick={onHint}>
                {ui.hintVisible ? "Hide" : "Hint"} <span className="kbd">{hintKey}</span>
              </button>
              <button className="btn btn-sm flex-1" onClick={onAuto}>
                Place <span className="kbd">K</span>
              </button>
            </div>
          </>
        )}
      </div>
      {settings.coachPace > 0 && !ui.done && (
        <div className="border-t border-line px-3.5 py-3">
          <div className="flex items-baseline justify-between text-xs">
            <span className="text-dim">Timer · {settings.coachPace.toFixed(2)} PPS</span>
            <span className="num text-ink" ref={bindHud("paceLeft")} />
          </div>
          <div className="mt-2 h-[3px] bg-white/10">
            <span className="block h-full" ref={bindHud("paceBar")} />
          </div>
          <div className="num mt-1.5 flex justify-between text-[11px] text-dim">
            <span>
              {ui.runPieces} pieces ≈ {paceTime(settings.coachPace, ui.runPieces)}
            </span>
            <span className={ui.timeouts ? "text-rose-300" : ""}>
              {ui.timeouts} timeout{ui.timeouts === 1 ? "" : "s"}
            </span>
          </div>
        </div>
      )}
      <button className="flex items-center justify-between border-t border-line px-3.5 py-2.5 text-xs text-dim hover:text-ink" onClick={onGhost}>
        <span>
          Always show spot <span className="kbd ml-1">G</span>
        </span>
        <span className={`h-2.5 w-2.5 rounded-[2px] border ${settings.coachGhost ? "border-ink bg-ink" : "border-white/30"}`} />
      </button>
    </div>
  );
}

// ---------------- watch ----------------
const KEY_GRID: { k: GameKey; label: string }[] = [
  { k: "hold", label: "HOLD" },
  { k: "rotateCCW", label: "↺" },
  { k: "rotate180", label: "180" },
  { k: "rotateCW", label: "↻" },
  { k: "moveLeft", label: "←" },
  { k: "softDrop", label: "↓" },
  { k: "moveRight", label: "→" },
  { k: "hardDrop", label: "DROP" },
];

function WatchPanel({
  ui,
  keysRef,
  x,
  top,
  w,
  onToggleHint,
  onPractice,
  reviewOpen,
  reviewReady,
  onReview,
}: {
  ui: WatchUi;
  keysRef: React.RefObject<Record<string, HTMLDivElement | null>>;
  x: number;
  top: number;
  w: number;
  onToggleHint: () => void;
  onPractice: () => void;
  reviewOpen: boolean;
  reviewReady: boolean;
  onReview: () => void;
}) {
  return (
    <div className="panel absolute flex flex-col" style={{ left: x, top, width: w }}>
      <div className="grid grid-cols-4 gap-1 p-2.5">
        {KEY_GRID.map(({ k, label }) => (
          <div
            key={k}
            ref={(el) => void (keysRef.current[k] = el)}
            data-on="0"
            className="flex h-7 items-center justify-center rounded-[3px] border border-line font-display text-[9px] font-bold text-dim data-[on='1']:border-ink data-[on='1']:bg-ink data-[on='1']:text-[#0b0c10]"
          >
            {label}
          </div>
        ))}
      </div>
      {ui.type && (
        <div className="border-t border-line px-2.5 py-2 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="text-dim">Piece {ui.piece + 1}</span>
            <MiniPiece type={ui.type} size={6} />
          </div>
          <div className="mt-1.5 flex min-h-[1.5em] flex-wrap gap-1">
            {ui.proKeys.map((k, i) => (
              <span key={i} className="kbd">
                {keyLabel(k)}
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-1 border-t border-line p-2">
        {LOCAL_FEATURES && (
          <button className="btn btn-sm justify-between" onClick={onReview}>
            {reviewOpen ? "Hide review" : "Review"} <span className="kbd">R</span>
          </button>
        )}
        {!(reviewOpen && reviewReady) && (
          <button className="btn btn-sm justify-between" onClick={onToggleHint}>
            {ui.showHint ? "Hide landing" : "Landing spot"} <span className="kbd">H</span>
          </button>
        )}
        <button className="btn btn-sm justify-between" onClick={onPractice}>
          Coach here <span className="kbd">P</span>
        </button>
      </div>
    </div>
  );
}

function WatchControls({
  ui,
  scrubRef,
  timeRef,
  ctl,
}: {
  ui: WatchUi;
  scrubRef: React.RefObject<HTMLInputElement | null>;
  timeRef: (el: HTMLSpanElement | null) => void;
  ctl: { toggle: () => void; step: (d: number) => void; seek: (t: number) => void; speed: (v: number) => void };
}) {
  const speeds = [0.25, 0.5, 1, 2, 4];
  return (
    <div className="panel absolute flex flex-col gap-2 px-3 py-2.5" style={{ left: BX - 40, width: BW + 80, top: BY + BH + 14 }}>
      <input
        ref={scrubRef}
        type="range"
        className="slider"
        min={0}
        max={ui.end}
        step={0.1}
        defaultValue={0}
        onInput={(e) => ctl.seek(Number((e.target as HTMLInputElement).value))}
      />
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1">
          <button className="btn btn-sm btn-ghost" onClick={() => ctl.step(-1)} title="Previous piece (←)">
            ◀
          </button>
          <button className="btn btn-sm w-12" onClick={ctl.toggle} title="Play / pause (Space)">
            {ui.playing ? "❚❚" : "▶"}
          </button>
          <button className="btn btn-sm btn-ghost" onClick={() => ctl.step(1)} title="Next piece (→)">
            ▶
          </button>
          <span className="num ml-2 whitespace-nowrap text-[11px] text-dim" ref={timeRef} />
        </div>
        <div className="flex items-center">
          {speeds.map((s) => (
            <button
              key={s}
              onClick={() => ctl.speed(s)}
              className={`num px-1.5 py-0.5 text-[11px] ${ui.speed === s ? "text-ink" : "text-dim hover:text-ink"}`}
            >
              {s}×
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------- results ----------------
function Results({
  r,
  mobile = false,
  onRetry,
  onMenu,
  onWatch,
  onReview,
  onPractice,
  retryKey,
}: {
  r: ResultData;
  mobile?: boolean;
  onRetry: () => void;
  onMenu: () => void;
  onWatch: (() => void) | null;
  onReview: (() => void) | null;
  onPractice: ((k: number) => void) | null;
  retryKey: string;
}) {
  const [copied, setCopied] = useState(false);
  const timed = r.mode === "40l" && r.reason === "clear";
  const title = r.reason === "clear" ? "Cleared" : r.reason === "timeup" ? "Time" : "Topped out";
  const copyText = r.mode === "blitz" ? String(r.score) : fmtTime(r.timeMs);
  const [main, ms] = timed ? splitTime(r.timeMs) : [r.mode === "blitz" ? r.score.toLocaleString() : `${r.lines} lines`, ""];
  const copy = useCallback(() => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    };
    const fallback = () => {
      const ta = document.createElement("textarea");
      ta.value = copyText;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (ok) done();
      return ok;
    };
    try {
      fallback();
    } catch {}
    navigator.clipboard?.writeText(copyText).then(done, () => {});
  }, [copyText]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyC") copy();
      else if (e.code === "KeyV" && !e.ctrlKey && !e.metaKey && onReview) onReview();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [copy, onReview]);

  const stats: [string, string][] = [
    ["PPS", r.pps.toFixed(2)],
    ["KPP", r.kpp.toFixed(2)],
    ["Finesse", `${r.finesse.toFixed(1)}%`],
    ["Pieces", String(r.pieces)],
    ["Holds", String(r.holds)],
    [r.mode === "blitz" ? "Lines" : "Score", r.mode === "blitz" ? String(r.lines) : r.score.toLocaleString()],
  ];
  if (r.finesseResets !== null) stats.push(["Finesse resets", String(r.finesseResets)]);
  if (r.timerResets) stats.push([`Timeouts · ${r.timerResets.pace.toFixed(2)} PPS`, String(r.timerResets.count)]);
  return (
    <div
      className={mobile ? "anim-fade absolute inset-0 z-20 flex items-center justify-center overflow-y-auto bg-black/50 p-4" : "absolute"}
      style={mobile ? undefined : { left: BX + 8, width: BW - 16, top: BY + BH / 2, transform: "translateY(-50%)" }}
    >
      <div className={`panel anim-in w-full !bg-[rgba(13,14,19,0.97)] p-5 ${mobile ? "my-auto max-w-[360px]" : ""}`}>
        <div className="flex items-center justify-between">
          <span className="label">{title}</span>
          {r.pb && <span className="label !text-accent">New PB</span>}
        </div>
        <button className="group mt-2 flex items-baseline gap-3 text-left" onClick={copy} title="Copy (Ctrl/⌘+C)">
          <span className="num text-[46px] leading-none text-white">
            {main}
            {ms && <span className="text-[24px] text-white/55">{ms}</span>}
          </span>
          <span className="text-xs text-dim group-hover:text-ink">{copied ? "Copied" : "Copy"}</span>
        </button>
        {(r.prevPb !== null && !r.pb && timed) || (r.proTimeMs !== null && r.proName && timed) ? (
          <div className="num mt-2 space-y-0.5 text-xs text-dim">
            {r.prevPb !== null && !r.pb && timed && (
              <div>
                PB {fmtTime(r.prevPb)} (+{((r.timeMs - r.prevPb) / 1000).toFixed(3)})
              </div>
            )}
            {r.proTimeMs !== null && r.proName && timed && (
              <div>
                {r.proName} {fmtTime(r.proTimeMs)} ({r.timeMs <= r.proTimeMs ? "−" : "+"}
                {(Math.abs(r.timeMs - r.proTimeMs) / 1000).toFixed(2)})
              </div>
            )}
          </div>
        ) : null}

        {r.coach && (
          <div className="mt-4 border-t border-line pt-3">
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-dim">First-try accuracy</span>
              <span className="num">{r.coach.accuracy.toFixed(0)}%</span>
            </div>
            {r.coach.misses.length > 0 && onPractice && (
              <div className="mt-2.5">
                <div className="mb-1.5 text-[11px] text-dim">Most missed. Click to drill from there.</div>
                <div className="flex flex-wrap gap-1">
                  {r.coach.misses.slice(0, 8).map(([k, n]) => (
                    <button key={k} className="btn btn-sm num" onClick={() => onPractice(Math.max(0, k))}>
                      #{k + 1} <span className="text-rose-300">×{n}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="mt-4 grid grid-cols-3 gap-y-2.5 border-t border-line pt-3">
          {stats.map(([l, v]) => (
            <div key={l}>
              <div className="label !text-[10px]">{l}</div>
              <div className="num text-sm">{v}</div>
            </div>
          ))}
        </div>
        {onReview && (
          <button
            className="group mt-4 flex w-full items-center gap-3 rounded-[3px] border border-line bg-white/[0.04] px-3 py-2.5 text-left transition-colors hover:bg-white/[0.08]"
            onClick={onReview}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" className="text-ink" aria-hidden>
              <path d="M12 1.5l2.3 6.6 6.7 2.4-6.7 2.4L12 19.5l-2.3-6.6L3 10.5l6.7-2.4z" />
            </svg>
            <span className="flex-1">
              <span className="block text-sm font-medium">Review with Claude</span>
              <span className="block text-[11px] text-dim">Every move rated and explained on the board</span>
            </span>
            <span className="kbd">V</span>
          </button>
        )}
        <div className="mt-3 flex gap-1.5">
          <button className="btn btn-primary flex-1" onClick={onRetry}>
            Retry <span className="kbd !border-black/25 !text-black/60">{retryKey}</span>
          </button>
          {onWatch && (
            <button className="btn" onClick={onWatch}>
              Watch
            </button>
          )}
          <button className="btn" onClick={onMenu}>
            Menu
          </button>
        </div>
        <div className="mt-2.5 truncate text-[11px] text-dim">
          {r.savedId === null
            ? "Saving replay…"
            : r.savedId
              ? LOCAL_FEATURES
                ? `Saved to replays/games/${r.savedId}`
                : "Saved to My games"
              : "Not saved (no lines cleared)"}
        </div>
      </div>
    </div>
  );
}

// ---------------- review overlay ----------------
/** The placement the plan starts from: Claude's better move when it is shown, otherwise what was played. */
function planFirst(r: GameReview, k: number, showBetter: boolean): Candidate | null {
  const e = r.engine[k];
  const m = r.moves[k];
  if (!e || !m) return null;
  const bc = showBetter && m.better ? e.candidates.find((c) => c.id === m.better!.candidate) : null;
  return bc ?? e.played;
}

function buildOverlay(r: GameReview, k: number, showBetter: boolean, plan: PlanStep[]): ReviewOverlay | null {
  const e = r.engine[k];
  const m = r.moves[k];
  if (!e || !m) return null;
  const meta = RATING_META[m.rating];
  const bc = showBetter && m.better ? e.candidates.find((c) => c.id === m.better!.candidate) : null;
  const pm = r.moves[k - 1];
  const fc = pm?.fix?.candidate ? e.candidates.find((c) => c.id === pm.fix!.candidate) : null;
  return {
    played: { cells: e.played.cells, color: meta.color, icon: meta.icon },
    better: bc ? { cells: bc.cells, type: bc.type, label: `BETTER${bc.hold ? " · HOLD" : ""}` } : null,
    fix: fc && !(bc && bc.id === fc.id) ? { cells: fc.cells, type: fc.type, label: `FIX${fc.hold ? " · HOLD" : ""}` } : null,
    holes: e.newHoles,
    plan: plan.map((p, i) => ({ type: p.type, cells: p.cells, n: i + 2 })),
    marks: m.marks,
    columns: m.columns,
  };
}
