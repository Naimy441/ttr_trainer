"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { MiniPiece } from "./ui";
import type { ReviewProgress } from "@/lib/review/client";
import { GameReview, RATING_META, RATINGS, Rating } from "@/lib/review/types";
import type { PlanStep } from "@/lib/review/analyze";
import type { PieceType } from "@/lib/engine/pieces";

type PlanUi = { k: number; first: PieceType; steps: PlanStep[] } | null;
interface PlanProps {
  showPlan: boolean;
  onTogglePlan: () => void;
  plan: PlanUi;
}
import { fmtTime } from "@/lib/storage";

export type ReviewState =
  | { status: "checking" }
  | { status: "idle" }
  | { status: "loading"; progress: ReviewProgress | null; startedAt: number }
  | { status: "error"; error: string }
  | { status: "ready"; review: GameReview };

const BAD: Rating[] = ["inaccuracy", "mistake", "blunder"];

export function RatingBadge({ r, size = 20 }: { r: Rating; size?: number }) {
  const m = RATING_META[r];
  const ic = m.icon;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="shrink-0" role="img" aria-label={m.label}>
      <title>{m.label}</title>
      <circle cx="12" cy="12" r="12" fill={m.color} />
      <path
        d={ic.path}
        fill={ic.stroke ? "none" : "#fff"}
        stroke={ic.stroke ? "#fff" : "none"}
        strokeWidth={ic.width}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function ReviewPanel({
  state,
  piece,
  own,
  showBetter,
  onToggleBetter,
  onSeek,
  onAnalyze,
  onCancel,
  onClose,
  style,
  ...planProps
}: {
  state: ReviewState;
  piece: number;
  own: boolean;
  showBetter: boolean;
  onToggleBetter: () => void;
  showPlan: boolean;
  onTogglePlan: () => void;
  plan: PlanUi;
  onSeek: (k: number) => void;
  onAnalyze: () => void;
  onCancel: () => void;
  onClose: () => void;
  style: React.CSSProperties;
}) {
  return (
    <div className="panel absolute flex flex-col overflow-hidden" style={style}>
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Spark />
          <span className="label !text-ink">Game Review</span>
        </div>
        <button className="btn btn-sm btn-ghost !px-2 text-lg leading-none" onClick={onClose} title="Hide review (R)">
          ×
        </button>
      </div>
      {state.status === "checking" && <div className="p-5 text-sm text-dim">Looking for a saved review…</div>}
      {state.status === "idle" && <Idle own={own} onAnalyze={onAnalyze} />}
      {state.status === "loading" && <Loading p={state.progress} startedAt={state.startedAt} onCancel={onCancel} />}
      {state.status === "error" && (
        <div className="flex flex-col gap-3 p-5 text-sm">
          <div className="rounded-[3px] border border-rose-400/30 bg-rose-500/10 p-3 text-rose-200">{state.error}</div>
          <button className="btn btn-primary" onClick={onAnalyze}>
            Try again
          </button>
        </div>
      )}
      {state.status === "ready" && (
        <Ready review={state.review} piece={piece} showBetter={showBetter} onToggleBetter={onToggleBetter} onSeek={onSeek} onAnalyze={onAnalyze} {...planProps} />
      )}
    </div>
  );
}

/** Renders text with every "#N" (and both ends of "#N-M") turned into a link that jumps to that move. */
function MoveText({ text, onSeek, max }: { text: string; onSeek: (k: number) => void; max: number }) {
  // "#N", plus the end of a range "#N-M" / "#N–M" (with or without the second #)
  const parts = text.split(/(#\d+|(?<=#\d+ ?[-–] ?)\d+)/);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^#?(\d+)$/.exec(p);
        const k = m ? Number(m[1]) - 1 : -1;
        if (k < 0 || k >= max) return p;
        return (
          <span
            key={i}
            role="link"
            tabIndex={0}
            className="num cursor-pointer text-[#9db8ff] underline decoration-dotted underline-offset-2 hover:text-white"
            onClick={(e) => {
              e.stopPropagation();
              onSeek(k);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.stopPropagation();
                onSeek(k);
              }
            }}
          >
            {p}
          </span>
        );
      })}
    </>
  );
}

function Spark() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="text-ink" aria-hidden>
      <path d="M12 1.5l2.3 6.6 6.7 2.4-6.7 2.4L12 19.5l-2.3-6.6L3 10.5l6.7-2.4z" />
      <path d="M19.5 15.5l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z" opacity=".7" />
    </svg>
  );
}

function Idle({ own, onAnalyze }: { own: boolean; onAnalyze: () => void }) {
  return (
    <div className="flex flex-1 flex-col gap-4 p-5">
      <p className="text-sm leading-relaxed text-ink/90">
        Claude reviews {own ? "your" : "this"} game piece by piece: rates every placement, explains the ideas, shows what to play instead and how to recover
        from mistakes, right on the board.
      </p>
      <ul className="space-y-1.5 text-xs text-dim">
        <li>• Respects {own ? "your" : "the player's"} stacking style (6-3, 9-0, …)</li>
        <li>• Every move rated, Best to Blunder</li>
        <li>• Better placements and fixes drawn on the board</li>
      </ul>
      <button className="btn btn-primary mt-1 h-10" onClick={onAnalyze}>
        <Spark /> Analyze with Claude
      </button>
    </div>
  );
}

function Loading({ p, startedAt, onCancel }: { p: ReviewProgress | null; startedAt: number; onCancel: () => void }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSecs((performance.now() - startedAt) / 1000), 250);
    return () => clearInterval(t);
  }, [startedAt]);
  // progress: engine scan is quick; AI sections are the bulk. Characters streamed keep the bar alive between sections.
  const total = p?.total || 1;
  const done = p?.done ?? 0;
  const est = p && p.stage !== "engine" ? Math.min(0.97, 0.05 + 0.9 * ((done + Math.min(0.9, p.chars / (total * 9000))) / total)) : Math.min(0.05, secs / 40);
  const steps = [
    { label: "Engine scan", sub: "", state: p && p.stage !== "engine" ? "done" : "active" },
    {
      label: "Claude review",
      sub: p && p.stage !== "engine" ? `${done} of ${total} sections` : "",
      state: p?.stage === "done" ? "done" : p && p.stage === "ai" ? "active" : "todo",
    },
  ];
  return (
    <div className="flex flex-1 flex-col gap-5 p-5">
      <div>
        <div className="flex items-baseline justify-between text-sm">
          <span>Reviewing…</span>
          <span className="num text-xs text-dim">{secs.toFixed(0)}s</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-ink transition-[width] duration-300" style={{ width: `${est * 100}%` }} />
        </div>
      </div>
      <div className="space-y-3">
        {steps.map((s) => (
          <div key={s.label} className="flex items-start gap-3">
            <span
              className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${s.state === "done" ? "bg-emerald-400" : s.state === "active" ? "animate-pulse bg-accent" : "bg-white/15"}`}
            />
            <div>
              <div className="text-sm">{s.label}</div>
              {s.sub && <div className="text-xs text-dim">{s.sub}</div>}
            </div>
          </div>
        ))}
      </div>
      <button className="btn btn-sm self-start" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- ready
function Ready({
  review,
  piece,
  showBetter,
  onToggleBetter,
  onSeek,
  onAnalyze,
  ...planProps
}: {
  review: GameReview;
  piece: number;
  showBetter: boolean;
  onToggleBetter: () => void;
  onSeek: (k: number) => void;
  onAnalyze: () => void;
} & PlanProps) {
  const [tab, setTab] = useState<"moves" | "summary">("summary");
  const n = review.engine.length;
  const sum = review.summary;
  return (
    <>
      <div className="flex items-center gap-4 border-b border-line px-4 py-3">
        <div>
          <div className="label !text-[10px]">Accuracy</div>
          <div className="num text-[38px] leading-none text-white">{review.accuracy.toFixed(1)}</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="rounded-[3px] border border-[#3fd6c8]/40 bg-[#3fd6c8]/10 px-1.5 py-0.5 font-display text-[11px] font-bold tracking-wider text-[#7fe9df]">
              {sum?.style.label ?? review.style.label}
            </span>
            <span className="truncate text-[11px] text-dim">
              {review.mode === "blitz" ? `${review.stats.lines} lines` : review.stats.reason === "clear" ? fmtTime(review.stats.timeMs) : `${review.stats.lines} lines`} ·{" "}
              {review.stats.pps.toFixed(2)} pps
            </span>
          </div>
          {sum && <div className="mt-1.5 line-clamp-2 text-[15px] leading-snug">{sum.headline}</div>}
        </div>
      </div>
      <Timeline review={review} piece={piece} onSeek={onSeek} />
      <div className="flex border-b border-line px-2">
        {(["summary", "moves"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`label border-b-2 px-3 py-2 transition-colors ${tab === t ? "border-ink !text-ink" : "border-transparent hover:!text-ink"}`}
          >
            {t === "moves" ? "Moves" : "Summary"}
          </button>
        ))}
        <div className="flex-1" />
        <span className="num self-center pr-2 text-[11px] text-dim">
          {Math.min(piece + 1, n)}/{n}
        </span>
      </div>
      {tab === "moves" ? (
        <Moves review={review} piece={piece} showBetter={showBetter} onToggleBetter={onToggleBetter} onSeek={onSeek} {...planProps} />
      ) : (
        <Summary review={review} onSeek={(k) => onSeek(k)} onMoves={() => setTab("moves")} onAnalyze={onAnalyze} />
      )}
    </>
  );
}

const SEVERE: Partial<Record<Rating, number>> = { brilliant: 3.4, great: 3, inaccuracy: 2.6, mistake: 3.3, blunder: 4 };

function Timeline({ review, piece, onSeek }: { review: GameReview; piece: number; onSeek: (k: number) => void }) {
  const n = review.engine.length;
  const W = 546,
    H = 64,
    PT = 9,
    PB = 7;
  const maxH = Math.max(14, ...review.engine.map((e) => e.maxH)) + 1;
  const X = (i: number) => ((i + 0.5) / n) * W;
  const Y = (h: number) => PT + (1 - Math.min(h, maxH) / maxH) * (H - PT - PB);
  const pts = review.engine.map((e, i) => [X(i), Y(e.maxH)] as const);
  const line = useMemo(() => {
    // smooth through midpoints
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i - 1][0] + pts[i][0]) / 2,
        my = (pts[i - 1][1] + pts[i][1]) / 2;
      d += ` Q${pts[i - 1][0].toFixed(1)},${pts[i - 1][1].toFixed(1)} ${mx.toFixed(1)},${my.toFixed(1)}`;
    }
    const l = pts[pts.length - 1];
    return d + ` L${l[0].toFixed(1)},${l[1].toFixed(1)}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review]);
  const area = `${line} L${W},${H} L0,${H} Z`;
  const keys = review.summary?.keyMoments.map((km) => km.piece) ?? [];
  const [hover, setHover] = useState<number | null>(null);
  const last = useRef(-1);
  const idxAt = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n)));
  };
  const seek = (k: number) => {
    if (k === last.current) return;
    last.current = k;
    onSeek(k);
  };
  const cur = Math.min(piece, n - 1);
  const cx = X(cur);
  return (
    <div
      className="relative cursor-ew-resize touch-none select-none border-b border-line bg-black/25"
      style={{ height: H }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        last.current = -1;
        seek(idxAt(e));
      }}
      onPointerMove={(e) => {
        const k = idxAt(e);
        setHover(k);
        if (e.buttons & 1) seek(k);
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full">
        <defs>
          <linearGradient id="tl-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#eceef3" stopOpacity="0.22" />
            <stop offset="1" stopColor="#eceef3" stopOpacity="0.02" />
          </linearGradient>
          <clipPath id="tl-past">
            <rect x="0" y="0" width={cx} height={H} />
          </clipPath>
        </defs>
        <rect x="0" y="0" width={W} height={Y(14)} fill="rgba(229,55,42,0.07)" />
        <line x1="0" x2={W} y1={Y(14)} y2={Y(14)} stroke="rgba(229,55,42,0.25)" strokeDasharray="3 4" />
        <path d={area} fill="rgba(236,238,243,0.05)" />
        <path d={line} fill="none" stroke="rgba(236,238,243,0.28)" strokeWidth="1.5" />
        <g clipPath="url(#tl-past)">
          <path d={area} fill="url(#tl-fill)" />
          <path d={line} fill="none" stroke="rgba(236,238,243,0.85)" strokeWidth="1.8" />
        </g>
        {keys.map((k) => (
          <rect key={`k${k}`} x={X(k) - 1} y={H - 4} width="2" height="4" fill="#eceef3" opacity="0.5" />
        ))}
        {review.moves.map((m, i) => {
          const r = SEVERE[m.rating];
          if (!r) return null;
          return <circle key={i} cx={pts[i][0]} cy={pts[i][1]} r={hover === i ? r + 1.2 : r} fill={RATING_META[m.rating].color} stroke="rgb(13,14,19)" strokeWidth="1.5" />;
        })}
        {hover !== null && hover !== cur && <line x1={X(hover)} x2={X(hover)} y1={0} y2={H} stroke="rgba(255,255,255,0.3)" />}
        <line x1={cx} x2={cx} y1={0} y2={H} stroke="#fff" strokeWidth="1.5" />
        <circle cx={cx} cy={pts[cur][1]} r="4.5" fill="#fff" stroke="rgb(13,14,19)" strokeWidth="2" />
      </svg>
      <span className="pointer-events-none absolute left-2 top-1 font-display text-[9px] font-semibold uppercase tracking-[0.14em] text-dim/70">Stack height</span>
      {hover !== null && (
        <div
          className="pointer-events-none absolute bottom-1.5 flex -translate-x-1/2 items-center gap-1.5 rounded-[3px] border border-line bg-[rgb(13,14,19)] px-1.5 py-0.5 text-[11px] shadow-lg"
          style={{ left: `${Math.max(7, Math.min(93, ((hover + 0.5) / n) * 100))}%` }}
        >
          <RatingBadge r={review.moves[hover].rating} size={13} />
          <span className="num">#{hover + 1}</span>
          <span className="text-dim">{RATING_META[review.moves[hover].rating].label}</span>
        </div>
      )}
    </div>
  );
}

function Chevron({ dir, dim = false }: { dir: 1 | -1; dim?: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className={dim ? "text-dim" : ""} aria-hidden>
      <path d={dir > 0 ? "M9 5l7 7-7 7" : "M15 5l-7 7 7 7"} />
    </svg>
  );
}

function PlanChip({ n, type, hold }: { n: number; type: PieceType; hold: boolean }) {
  return (
    <span className="flex h-7 items-center gap-1.5 rounded-[3px] border border-line bg-black/30 px-1.5">
      <span className="num text-[11px] text-dim">{n}</span>
      <MiniPiece type={type} size={6} />
      {hold && <span className="font-display text-[9px] font-bold tracking-wider text-dim">HOLD</span>}
    </span>
  );
}

function Moves({
  review,
  piece,
  showBetter,
  onToggleBetter,
  onSeek,
  ...planProps
}: {
  review: GameReview;
  piece: number;
  showBetter: boolean;
  onToggleBetter: () => void;
  onSeek: (k: number) => void;
} & PlanProps) {
  const n = review.engine.length;
  const k = Math.min(piece, n - 1);
  const atEnd = piece >= n;
  const listRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const counts = review.counts;
  const nextOf = (pred: (i: number) => boolean, dir = 1) => {
    for (let i = k + dir; i >= 0 && i < n; i += dir) if (pred(i)) return i;
    return -1;
  };
  useEffect(() => {
    if (cardRef.current) cardRef.current.scrollTop = 0;
    const el = listRef.current?.querySelector(`[data-k="${k}"]`) as HTMLElement | null;
    const list = listRef.current;
    // scroll only the list itself (scrollIntoView would also nudge the panel and the stage)
    if (el && list) {
      const top = el.offsetTop; // the list is position:relative, so this is relative to it
      if (top < list.scrollTop) list.scrollTop = top;
      else if (top + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + el.offsetHeight - list.clientHeight;
    }
  }, [k]);
  const nextBad = nextOf((i) => BAD.includes(review.moves[i].rating));
  const prevBad = nextOf((i) => BAD.includes(review.moves[i].rating), -1);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-4 gap-px border-b border-line bg-line">
        {RATINGS.map((r) => (
          <button
            key={r}
            className="flex items-center gap-2 bg-[rgb(13,14,19)] px-2.5 py-2 text-left hover:bg-white/[0.05] disabled:opacity-35"
            disabled={!counts[r]}
            onClick={() => {
              const j = nextOf((i) => review.moves[i].rating === r);
              const first = review.moves.findIndex((m) => m.rating === r);
              onSeek(j >= 0 ? j : first);
            }}
            title={`Jump to next ${RATING_META[r].label.toLowerCase()}`}
          >
            <RatingBadge r={r} size={18} />
            <span className="num text-[13px]">{counts[r]}</span>
            <span className="truncate text-[11px] text-dim">{RATING_META[r].label}</span>
          </button>
        ))}
      </div>

      {/* fixed height so stepping between pieces never moves the controls and list below */}
      <div ref={cardRef} className="scroll-thin h-[272px] shrink-0 overflow-y-auto border-b border-line">
        <MoveCard review={review} k={k} atEnd={atEnd} showBetter={showBetter} onToggleBetter={onToggleBetter} onSeek={onSeek} {...planProps} />
      </div>

      <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
        <button className="btn btn-sm" disabled={prevBad < 0} onClick={() => onSeek(prevBad)} title="Previous mistake (Shift+M)">
          <Chevron dir={-1} /> Prev mistake <span className="kbd">⇧M</span>
        </button>
        <div className="flex-1" />
        <button className="btn btn-sm" disabled={nextBad < 0} onClick={() => onSeek(nextBad)} title="Next mistake (M)">
          Next mistake <Chevron dir={1} /> <span className="kbd">M</span>
        </button>
      </div>

      <div ref={listRef} className="relative scroll-thin min-h-0 flex-1 overflow-y-auto">
        {review.moves.map((m, i) => {
          const e = review.engine[i];
          return (
            <button
              key={i}
              data-k={i}
              onClick={() => onSeek(i)}
              className={`flex w-full items-center gap-2.5 border-l-2 px-3.5 py-2 text-left text-[13px] transition-colors ${
                i === k && !atEnd ? "border-l-ink bg-white/[0.08]" : "border-l-transparent hover:bg-white/[0.04]"
              }`}
            >
              <span className="num w-8 shrink-0 text-dim">#{i + 1}</span>
              <span className="flex w-7 shrink-0 justify-center">
                <MiniPiece type={e.type} size={5} />
              </span>
              <RatingBadge r={m.rating} size={17} />
              <span className={`min-w-0 flex-1 truncate ${BAD.includes(m.rating) ? "text-ink" : "text-dim"}`}>{m.comment || RATING_META[m.rating].label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function MoveCard({
  review,
  k,
  atEnd,
  showBetter,
  onToggleBetter,
  onSeek,
  showPlan,
  onTogglePlan,
  plan,
}: {
  review: GameReview;
  k: number;
  atEnd: boolean;
  showBetter: boolean;
  onToggleBetter: () => void;
  onSeek: (k: number) => void;
} & PlanProps) {
  if (atEnd)
    return (
      <div className="px-4 py-4 text-sm text-dim">
        End of game. Step back with <span className="kbd">←</span> or open the Summary tab.
      </div>
    );
  const m = review.moves[k];
  const e = review.engine[k];
  const meta = RATING_META[m.rating];
  const better = m.better ? e.candidates.find((c) => c.id === m.better!.candidate) : null;
  const facts: string[] = [];
  facts.push(`${(e.thinkMs / 1000).toFixed(2)}s`);
  facts.push(`${e.inputs} key${e.inputs === 1 ? "" : "s"}${e.faults ? ` (+${e.faults})` : ""}`);
  if (e.held) facts.push("hold");
  if (e.softDropped) facts.push("soft drop");
  if (e.lines) facts.push(`${e.lines} line${e.lines > 1 ? "s" : ""}${e.spin !== "none" ? " T-spin" : ""}`);
  if (e.newHoles.length) facts.push(`+${e.newHoles.length} hole${e.newHoles.length > 1 ? "s" : ""}`);
  return (
    <div className="min-h-full px-5 py-4" style={{ background: `linear-gradient(90deg, ${meta.color}14, transparent 60%)` }}>
      <div className="flex items-center gap-2">
        <RatingBadge r={m.rating} size={26} />
        <span className="font-display text-[18px] font-semibold" style={{ color: meta.color }}>
          {meta.label}
        </span>
        <span className="text-xs text-dim">
          #{k + 1} <MiniPiece type={e.type} size={6} />
        </span>
        <div className="flex-1" />
        <span className="num text-[11px] text-dim">{facts.join(" · ")}</span>
      </div>
      {m.comment ? (
        <p className="mt-2.5 text-[15px] leading-relaxed text-ink/95"><MoveText text={m.comment} onSeek={onSeek} max={review.engine.length} /></p>
      ) : (
        <p className="mt-2 text-[13px] text-dim">No AI comment for this piece.</p>
      )}
      {(m.idea || (plan && plan.steps.length > 0)) && (
        <div className="mt-3 rounded-[3px] border border-line bg-white/[0.03] p-3">
          <div className="flex items-center justify-between">
            <span className="font-display text-[10px] font-bold tracking-wider text-[#9db8ff]">IDEA</span>
            {plan && plan.steps.length > 0 && (
              <button className="text-[11px] text-dim hover:text-ink" onClick={onTogglePlan}>
                {showPlan ? "Hide plan" : "Show plan"} <span className="kbd">I</span>
              </button>
            )}
          </div>
          {plan && plan.steps.length > 0 && (
            <div className="mt-2 flex items-center gap-1.5">
              <PlanChip n={1} type={plan.first} hold={false} />
              {plan.steps.map((st, i) => (
                <span key={i} className="flex items-center gap-1.5">
                  <Chevron dir={1} dim />
                  <PlanChip n={i + 2} type={st.type} hold={st.hold} />
                </span>
              ))}
              <span className="ml-1 text-[11px] text-dim">{showBetter && m.better ? "after the better move" : "after this move"}</span>
            </div>
          )}
          {m.idea && <div className="mt-2 text-[14px] leading-relaxed text-ink/90"><MoveText text={m.idea} onSeek={onSeek} max={review.engine.length} /></div>}
        </div>
      )}
      {m.better && better && (
        <div className="mt-2.5 rounded-[3px] border border-[#81b64c]/35 bg-[#81b64c]/[0.07] p-2.5">
          <div className="flex items-center justify-between">
            <span className="font-display text-[10px] font-bold tracking-wider text-[#a5d77a]">
              BETTER: {better.type.toUpperCase()}
              {better.hold ? " VIA HOLD" : ""}
            </span>
            <button className="text-[11px] text-dim hover:text-ink" onClick={onToggleBetter}>
              {showBetter ? "Hide on board" : "Show on board"} <span className="kbd">B</span>
            </button>
          </div>
          <div className="mt-1 text-[14px] leading-relaxed text-ink/90"><MoveText text={m.better.why} onSeek={onSeek} max={review.engine.length} /></div>
        </div>
      )}
      {m.fix && (
        <div className="mt-2 rounded-[3px] border border-[#5c9ded]/35 bg-[#5c9ded]/[0.07] p-2.5">
          <div className="flex items-center justify-between">
            <span className="font-display text-[10px] font-bold tracking-wider text-[#8dbbf5]">HOW TO RECOVER</span>
            {k + 1 < review.engine.length && (
              <button className="text-[11px] text-dim hover:text-ink" onClick={() => onSeek(k + 1)}>
                {m.fix.candidate ? "Show fix ▶" : "Next piece ▶"}
              </button>
            )}
          </div>
          <div className="mt-1 text-[14px] leading-relaxed text-ink/90"><MoveText text={m.fix.how} onSeek={onSeek} max={review.engine.length} /></div>
        </div>
      )}
    </div>
  );
}

function Summary({ review, onSeek, onMoves, onAnalyze }: { review: GameReview; onSeek: (k: number) => void; onMoves: () => void; onAnalyze: () => void }) {
  const s = review.summary;
  const go = (k: number) => {
    onSeek(k);
    onMoves();
  };
  const date = useMemo(() => new Date(review.createdAt), [review.createdAt]);
  if (!s) return <div className="p-4 text-sm text-dim">No summary available.</div>;
  const T = (t: string) => <MoveText text={t} onSeek={go} max={review.engine.length} />;
  return (
    <div className="scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 text-[14.5px] leading-relaxed">
      <p className="text-ink/95">{T(s.overview)}</p>

      <Section title="Style">
        <p className="text-ink/90">{T(s.style.verdict)}</p>
      </Section>

      <div className="grid grid-cols-1 gap-3">
        <Section title="Strengths" tone="#81b64c">
          <ul className="space-y-1">
            {s.strengths.map((x, i) => (
              <li key={i} className="flex gap-2">
                <span className="text-[#81b64c]">+</span>
                <span className="text-ink/90">{T(x)}</span>
              </li>
            ))}
          </ul>
        </Section>
        <Section title="To improve" tone="#ffa459">
          <ul className="space-y-1">
            {s.weaknesses.map((x, i) => (
              <li key={i} className="flex gap-2">
                <span className="text-[#ffa459]">−</span>
                <span className="text-ink/90">{T(x)}</span>
              </li>
            ))}
          </ul>
        </Section>
      </div>

      {s.keyMoments.length > 0 && (
        <Section title="Key moments">
          <div className="space-y-1">
            {s.keyMoments.map((km, i) => {
              const r = review.moves[km.piece]?.rating ?? "good";
              return (
                <button key={i} className="flex w-full gap-2.5 rounded-[3px] p-1.5 text-left hover:bg-white/[0.05]" onClick={() => go(km.piece)}>
                  <RatingBadge r={r} size={20} />
                  <span className="min-w-0">
                    <span className="font-medium">
                      <span className="num mr-1.5 text-dim">#{km.piece + 1}</span>
                      {km.title}
                    </span>
                    <span className="block text-[13px] text-dim">{T(km.note)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </Section>
      )}

      {s.phases.length > 0 && (
        <Section title="Phases">
          <div className="space-y-2">
            {s.phases.map((p, i) => (
              <button key={i} className="block w-full text-left hover:opacity-80" onClick={() => go(p.from)}>
                <span className="num mr-1.5 text-xs text-dim">
                  #{p.from + 1}–{p.to + 1}
                </span>
                <span className="font-medium">{p.title}</span>
                <span className="block text-[13px] text-dim">{T(p.note)}</span>
              </button>
            ))}
          </div>
        </Section>
      )}

      {s.drills.length > 0 && (
        <Section title="Practice" tone="#ffd34d">
          <div className="space-y-2">
            {s.drills.map((d, i) => (
              <div key={i}>
                <div className="font-medium">{d.title}</div>
                <div className="text-[13px] text-dim">{T(d.detail)}</div>
              </div>
            ))}
          </div>
        </Section>
      )}

      <div className="flex items-center justify-between border-t border-line pt-3 text-[11px] text-dim">
        <span>
          {review.model} · {date.toLocaleDateString()} {date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
        </span>
        <button className="hover:text-ink" onClick={onAnalyze}>
          Re-analyze
        </button>
      </div>
      {review.warnings.map((w) => (
        <div key={w} className="text-[11px] text-accent">
          {w}
        </div>
      ))}
    </div>
  );
}

function Section({ title, tone, children }: { title: string; tone?: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="label mb-1.5 !text-[10px]" style={tone ? { color: tone } : undefined}>
        {title}
      </div>
      {children}
    </div>
  );
}
