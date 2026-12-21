// Pattern drills: short situations cut from pro games. Each one shows the board, hold and queue the pro had,
// and asks for the pro's next few placements (judged like Coach). Situations are filtered by the stacking
// style the pro was using at that moment (the well column), so a drill set trains one shape of stack.
import { BOARD_W } from "../engine/pieces";
import type { LoadedReplay } from "../game/session";
import { detectStyle, heights, holeCells, styleLabel } from "../review/analyze";

export interface Situation {
  src: LoadedReplay;
  /** first piece of the situation (index into the replay's placements) */
  start: number;
  len: number;
  /** well column the pro was keeping (0-based from the left) */
  well: number;
}

/**
 * Every clean window of `len` pieces in a replay, labelled with its well column. A window is kept when the
 * pro kept the same well for all of it, made no new holes, had a stack to work with, and the game didn't end
 * inside it. Windows don't overlap.
 */
export function findSituations(src: LoadedReplay, len: number): Situation[] {
  const { analysis, rep } = src;
  const pl = analysis.placements;
  const snaps = analysis.pieceSnaps;
  const n = Math.min(pl.length, snaps.length - 1);
  if (n < len) return [];
  const boards = snaps.slice(0, n).map((s) => s.board);
  const { perPiece } = detectStyle(boards, pl.slice(0, n));
  const holes = snaps.slice(0, n + 1).map((s) => holeCells(s.board).length);
  const goal = rep.opts.objectiveLines;
  const linesAt = (k: number) => snaps[k].stats.lines; // lines cleared before piece k
  const out: Situation[] = [];
  let k = 0;
  while (k + len <= n) {
    const w = perPiece[k];
    let ok = w >= 0 && Math.max(...heights(boards[k])) >= 2;
    if (ok && goal > 0 && linesAt(k + len) >= goal) ok = false;
    for (let j = k; ok && j < k + len; j++) {
      if (perPiece[j] !== w || holes[j + 1] > holes[j]) ok = false;
    }
    if (ok) {
      out.push({ src, start: k, len, well: w });
      k += len;
    } else k++;
  }
  return out;
}

/** "6-3" style label for a well column, as used by the review. */
export function wellLabel(w: number): string {
  return styleLabel(w);
}

export const WELLS = Array.from({ length: BOARD_W }, (_, i) => i);

export interface DrillStats {
  /** situations finished */
  done: number;
  /** situations finished without a miss or hint */
  clean: number;
  /** pieces placed right on the first try / pieces judged */
  firstTry: number;
  judged: number;
  /** clean situations in a row */
  streak: number;
  bestStreak: number;
}

export interface DrillItem extends Situation {
  /** times this situation has already been served in this run */
  seen: number;
}

/** How many situations later a missed one comes back. */
const RETRY_GAP = 4;
/** A situation comes back at most this many times. */
const MAX_REPEATS = 2;

/** A drill session: a shuffled queue of situations; missed ones are queued again a few situations later. */
export class DrillRun {
  readonly pool: Situation[];
  readonly well: number;
  readonly len: number;
  queue: DrillItem[] = [];
  pos = 0;
  stats: DrillStats = { done: 0, clean: 0, firstTry: 0, judged: 0, streak: 0, bestStreak: 0 };
  /** outcome of the situation just finished, until the next one starts */
  last: { clean: boolean; misses: number; hinted: number; repeat: boolean } | null = null;

  constructor(pool: Situation[], well: number, len: number) {
    this.pool = pool;
    this.well = well;
    this.len = len;
    this.refill();
  }

  private refill() {
    const fresh = shuffle(this.pool.slice());
    // don't serve the same situation twice in a row across a reshuffle
    const prev = this.queue[this.queue.length - 1];
    if (prev && fresh.length > 1 && fresh[0].src === prev.src && fresh[0].start === prev.start) fresh.push(fresh.shift()!);
    this.queue.push(...fresh.map((s) => ({ ...s, seen: 0 })));
  }

  get current(): DrillItem {
    return this.queue[this.pos];
  }

  /** Number of the situation being played, counting from 1. */
  get number(): number {
    return this.pos + 1;
  }

  record(r: { misses: number; hinted: number; firstTry: number; judged: number }) {
    const st = this.stats;
    const clean = r.misses === 0 && r.hinted === 0;
    st.done++;
    st.firstTry += r.firstTry;
    st.judged += r.judged;
    if (clean) {
      st.clean++;
      st.streak++;
      st.bestStreak = Math.max(st.bestStreak, st.streak);
    } else st.streak = 0;
    const cur = this.current;
    const repeat = !clean && cur.seen < MAX_REPEATS;
    if (repeat) this.queue.splice(Math.min(this.queue.length, this.pos + 1 + RETRY_GAP), 0, { ...cur, seen: cur.seen + 1 });
    this.last = { clean, misses: r.misses, hinted: r.hinted, repeat };
  }

  next() {
    this.pos++;
    this.last = null;
    if (this.pos >= this.queue.length) this.refill();
  }
}

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
