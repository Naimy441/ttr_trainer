// Shared types for post-game review. Coordinates are internal engine cells: x 0..9, y 0..39 (y-down, visible rows 20..39).
import type { ModeId, SpinKind } from "../engine/engine";
import type { PieceType } from "../engine/pieces";

export type Rating = "brilliant" | "great" | "best" | "excellent" | "good" | "inaccuracy" | "mistake" | "blunder";

export const RATINGS: Rating[] = ["brilliant", "great", "best", "excellent", "good", "inaccuracy", "mistake", "blunder"];

export type Cell = [number, number];

export interface Candidate {
  /** "P" = what was played, "A" = engine's top choice, then "B", "C". */
  id: string;
  type: PieceType;
  cells: Cell[];
  hold: boolean;
  lines: number;
  spin: SpinKind;
  soft: boolean; // needs soft drop / tuck
  inputs: number; // fewest keys to reach (rotations + moves)
  holes: number; // total holes after the move
  maxH: number;
  value: number;
  loss: number; // value lost vs best
}

export interface EngineMove {
  i: number; // 0-based piece index
  type: PieceType;
  held: boolean;
  played: Candidate;
  candidates: Candidate[]; // A, B, C (distinct from played)
  rating: Rating; // engine's rating
  loss: number;
  newHoles: Cell[]; // holes created by the played move (on the board after it)
  well: number; // column the player is keeping as a well around this piece (-1 = none)
  maxH: number; // stack height before this piece
  holesBefore: number;
  thinkMs: number;
  inputs: number;
  optimal: number;
  faults: number;
  softDropped: boolean;
  lines: number;
  spin: SpinKind;
  linesTotal: number; // lines cleared after this piece
}

export interface StyleInfo {
  well: number; // dominant well column (-1 = none)
  label: string; // "6-3", "9-0", "no fixed well"…
  share: number; // fraction of the game spent with that well
  segments: { from: number; to: number; well: number; label: string }[];
}

export interface Mark {
  x: number;
  y: number;
  kind: "hole" | "problem" | "target" | "idea";
  label: string | null;
}

export interface ColumnMark {
  x: number;
  kind: "well" | "keep-clear" | "overstacked";
}

export interface MoveReview {
  rating: Rating;
  comment: string;
  idea: string | null;
  better: { candidate: string; why: string } | null;
  fix: { candidate: string | null; how: string } | null; // candidate refers to the NEXT piece's candidates
  marks: Mark[];
  columns: ColumnMark[];
  ai: boolean; // false = engine-only fallback text
}

export interface GameSummary {
  headline: string;
  overview: string;
  style: { label: string; verdict: string };
  strengths: string[];
  weaknesses: string[];
  phases: { from: number; to: number; title: string; note: string }[];
  keyMoments: { piece: number; title: string; note: string }[];
  drills: { title: string; detail: string }[];
}

export interface GameReview {
  version: 1;
  replay: { kind: "game" | "library"; id: string };
  createdAt: string;
  model: string;
  mode: ModeId;
  player: string;
  stats: {
    pieces: number;
    lines: number;
    timeMs: number;
    pps: number;
    kpp: number;
    finesse: number;
    holds: number;
    reason: string;
  };
  style: StyleInfo;
  accuracy: number;
  counts: Record<Rating, number>;
  engine: EngineMove[];
  moves: MoveReview[];
  summary: GameSummary | null;
  truncated: boolean;
  warnings: string[];
}

/**
 * Badge icon drawn in a 24×24 box centred on (12, 12). Every icon is a path so it is optically centred the same way
 * in the panel (SVG) and on the board (canvas). Stroked icons use round caps; "h.01" segments render as dots.
 */
export interface RatingIcon {
  path: string;
  stroke: boolean;
  width: number; // stroke width in the 24-box
}

const f = (n: number) => +n.toFixed(2);
/** Question mark centred on x = cx, vertically centred on 12, scaled by s. */
function q(cx: number, s = 1): string {
  const X = (dx: number) => f(cx + dx * s),
    Y = (dy: number) => f(12.47 + dy * s);
  return `M${X(-2.6)} ${Y(-3.4)}a${f(2.75 * s)} ${f(2.75 * s)} 0 1 1 ${f(4 * s)} ${f(2.45 * s)}c${f(-0.9 * s)} ${f(0.45 * s)} ${f(-1.4 * s)} ${f(1.05 * s)} ${f(-1.4 * s)} ${f(2.05 * s)}v${f(0.55 * s)}M${X(0)} ${Y(5.2)}h.01`;
}
/** Exclamation mark centred on x = cx. */
function e(cx: number, s = 1): string {
  return `M${f(cx)} ${f(12.3 - 5.8 * s)}v${f(7.4 * s)}M${f(cx)} ${f(12.3 + 5.2 * s)}h.01`;
}

export const STAR_PATH = "M12 6.1l1.92 3.88 4.28.62-3.1 3.02.73 4.26L12 15.87l-3.83 2.01.73-4.26-3.1-3.02 4.28-.62z";
export const CHECK_PATH = "M7.4 12.3l3 3 6.2-6.6";
export const DOUBLE_CHECK_PATH = "M6 12.25l2.6 2.6 5.2-5.7M12.4 14.45l.4.4 5.2-5.7";

export const RATING_META: Record<Rating, { label: string; color: string; icon: RatingIcon }> = {
  brilliant: { label: "Brilliant", color: "#1fbfa3", icon: { path: e(9.9, 0.92) + e(14.1, 0.92), stroke: true, width: 2.6 } },
  great: { label: "Great", color: "#4f8fe0", icon: { path: e(12), stroke: true, width: 2.8 } },
  best: { label: "Best", color: "#7fb544", icon: { path: STAR_PATH, stroke: false, width: 0 } },
  excellent: { label: "Excellent", color: "#93b84a", icon: { path: DOUBLE_CHECK_PATH, stroke: true, width: 2.3 } },
  good: { label: "Good", color: "#8fa88a", icon: { path: CHECK_PATH, stroke: true, width: 2.6 } },
  inaccuracy: { label: "Inaccuracy", color: "#e8b923", icon: { path: q(10.46, 0.86) + e(15.76, 0.86), stroke: true, width: 2.4 } },
  mistake: { label: "Mistake", color: "#f08a3c", icon: { path: q(11.85), stroke: true, width: 2.7 } },
  blunder: { label: "Blunder", color: "#e5372a", icon: { path: q(8.5, 0.78) + q(15.3, 0.78), stroke: true, width: 2.2 } },
};

/** Human coordinates (col 1..10 left→right, row 1..20 bottom→top). */
export const toHuman = (x: number, y: number) => ({ col: x + 1, row: 40 - y });
export const fromHuman = (col: number, row: number): Cell => [col - 1, 40 - row];
