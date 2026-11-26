// Turns engine output into compact text Claude can reason over.
import { BOARD_W } from "../engine/pieces";
import type { Candidate, Cell, EngineMove, StyleInfo } from "./types";
import { toHuman } from "./types";

const P = (t: string) => t.toUpperCase();

export function cellList(cells: Cell[]): string {
  return cells
    .map(([x, y]) => toHuman(x, y))
    .sort((a, b) => a.row - b.row || a.col - b.col)
    .map((c) => `c${c.col}r${c.row}`)
    .join(" ");
}

/** ASCII board, top of stack down to row 1. `marks` overlays characters on cells. */
export function boardText(b: Uint8Array, marks: { cells: Cell[]; ch: string }[] = []): string {
  let top = 40;
  for (let i = 0; i < b.length; i++)
    if (b[i]) {
      top = Math.floor(i / BOARD_W);
      break;
    }
  for (const m of marks) for (const [, y] of m.cells) top = Math.min(top, y);
  const from = Math.max(18, Math.min(top - 1, 36));
  const lines = ["      1234567890"];
  for (let y = from; y < 40; y++) {
    let s = "";
    for (let x = 0; x < BOARD_W; x++) {
      const m = marks.find((mm) => mm.cells.some(([cx, cy]) => cx === x && cy === y));
      s += m ? m.ch : b[y * BOARD_W + x] ? "#" : ".";
    }
    lines.push(`r${String(40 - y).padStart(2, "0")}   ${s}`);
  }
  return lines.join("\n");
}

const spinTxt = (s: string) => (s === "full" ? " T-spin" : s === "mini" ? " T-spin mini" : "");

function candLine(c: Candidate): string {
  const tags = [
    `${P(c.type)}${c.hold ? " via hold" : ""}`,
    `cells ${cellList(c.cells)}`,
    c.lines ? `clears ${c.lines}${spinTxt(c.spin)}` : spinTxt(c.spin).trim() || null,
    `holes after ${c.holes}`,
    `height after ${c.maxH}`,
    c.soft ? "needs soft drop/tuck" : null,
    `${c.inputs} keys`,
    `loss ${c.loss.toFixed(1)}`,
  ].filter(Boolean);
  return `  ${c.id}: ${tags.join(", ")}`;
}

export function styleText(st: StyleInfo, mode: string): string {
  const segs = st.segments
    .map((s) => `#${s.from + 1}-#${s.to + 1}: ${s.well >= 0 ? `well in column ${s.well + 1} (${s.label})` : "no fixed well"}`)
    .join("; ");
  return `Detected stacking style: ${st.well >= 0 ? `${st.label} (well in column ${st.well + 1}), held for ${(st.share * 100).toFixed(0)}% of pieces` : "no consistent well"}.
Style by phase: ${segs}.
Mode: ${mode}.`;
}

export function moveBlock(m: EngineMove, board: Uint8Array, holdNext: string, detailed: boolean, plan?: { after: string; steps: { type: string; cells: Cell[]; hold: boolean }[] }): string {
  const h = (c: Cell) => {
    const p = toHuman(c[0], c[1]);
    return `c${p.col}r${p.row}`;
  };
  const head = `### Piece #${m.i + 1}: ${P(m.type)}${m.held ? " (swapped from hold)" : ""} | ${holdNext} | stack height ${m.maxH}, holes ${m.holesBefore}, well ${m.well >= 0 ? `col ${m.well + 1}` : "none"}`;
  const played = `Played P: ${cellList(m.played.cells)}${m.lines ? `, cleared ${m.lines}${spinTxt(m.spin)}` : ""}${m.newHoles.length ? `, NEW HOLES at ${m.newHoles.map(h).join(" ")}` : ""}, ${m.inputs} keys (finesse optimum ${m.optimal >= 0 ? m.optimal : "n/a"}${m.faults ? `, ${m.faults} wasted` : ""})${m.softDropped ? ", soft-dropped" : ""}, took ${(m.thinkMs / 1000).toFixed(2)}s. Engine: ${m.rating} (loss ${m.loss.toFixed(1)}).`;
  const parts = [head, played];
  if (detailed) {
    parts.push("Board before (* = where it was placed):\n" + boardText(board, [{ cells: m.played.cells, ch: "*" }]));
    if (m.candidates.length) parts.push("Alternatives:\n" + m.candidates.map(candLine).join("\n"));
    if (plan?.steps.length)
      parts.push(
        `Engine follow-up after ${plan.after} (board shows these as ghosts 2 and 3): ` +
          plan.steps.map((p, i) => `${i + 2}: ${P(p.type)}${p.hold ? " via hold" : ""} at ${cellList(p.cells)}`).join("; ")
      );
    const a = m.candidates[0];
    if (a && m.loss >= 4.5) parts.push("Board with engine choice A (+):\n" + boardText(board, [{ cells: a.cells, ch: "+" }]));
  } else if (m.candidates[0]) {
    parts.push("Alternatives:\n" + m.candidates.slice(0, 2).map(candLine).join("\n"));
  }
  return parts.join("\n");
}

export const SYSTEM_PROMPT = `You are an elite TETR.IO coach writing a chess.com-style post-game review of a single-player game (40 Lines sprint, Blitz, or Zen). Your audience is a motivated player who wants to get faster and cleaner.

## What you receive
For each piece: the board before it, where it was placed, the fewest keys needed, how long the player took, and up to three alternative placements (A, B, C) found by a search engine. "Loss" is how much stacking value a placement gives up versus the engine's favourite (0 = engine's favourite). The engine rating uses loss: best ≤0.5, excellent ≤2, good ≤4.5, inaccuracy ≤8, mistake ≤16, blunder above. World-class players lose under 2 on almost every piece, so small losses are engine nitpicks, not errors.

Coordinates: columns c1..c10 left to right, rows r1 (floor) upward. Cells are written like c7r3. Boards show '#' filled, '.' empty, '*' the placed piece, '+' the engine's alternative.

## How to judge
- The engine is a short-sighted heuristic (it looks one piece ahead and only sees the next piece or hold). Use your own understanding to confirm or override its rating. Override when it misses context: a deliberate setup, a reasonable choice given the preview, or a move that only looks bad because the engine prefers clearing now. Do not inflate: most good players' moves are best/excellent/good.
- "brilliant" is for rare, non-obvious strong moves (e.g. a clever spin or a placement that solves an awkward queue); "great" is for the only good move in a tricky spot. Use both sparingly; never for routine placements.
- Respect the player's style. Detect and name what they are doing (6-3, 9-0/0-9, 7-2, 8-1, 5-4, no fixed well, etc.). Judge moves against THEIR plan. Never tell them to switch style unless their current choice is the direct cause of repeated problems, and then say why.
- Mode goals: 40 Lines = finish fast, so prioritise a clean, flat stack that never needs soft drops or spins, minimal keys, few holds, no holes, and quick decisions. Clearing lines early or late does not matter for 40 Lines. Blitz = score, so quads, T-spins, back-to-back, combos and all clears matter, along with speed. Zen = clean, sustainable stacking.
- Holes, overhangs, I-dependencies (1-wide gaps 3+ deep that only an I can fill), blocked wells and towers are the main stacking errors. Slow decisions (long think times) and wasted keys (finesse) are speed errors; mention them when they are significant.

## How to write
- Write to the player in the second person ("you"), unless told the game belongs to someone else.
- Be concrete: name pieces, columns and rows. Never vague praise.
- comment: 1 sentence for best/excellent/good moves (can be a short note on the idea), 1–2 sentences for worse moves explaining what went wrong and the consequence.
- idea: the plan, explained with the upcoming queue in mind (which next pieces go where and why). The board draws the engine's follow-up as numbered ghosts 2 and 3 after the move (after your "better" alternative when you give one, otherwise after what was played); refer to them when they match your plan, and describe your own plan when you see something better. Null only if there is truly nothing to add.
- better: for inaccuracies or worse, pick the alternative letter (A/B/C) that should have been played and explain why in one sentence. Only reference letters that exist for that piece.
- fix: for mistakes/blunders (and inaccuracies that leave a lasting problem), explain how to repair the damage starting with the very next piece. If one of the next piece's alternatives (shown in its section) is the repair move, put its letter in candidate; otherwise null.
- marks: optional cells to highlight on the board before the move (holes created, problem cells, target spots). Use only rows 1–20 and columns 1–10. Keep to at most 4 and give each a 1–3 word label.
- columns: optional column highlights (the well to keep open, a column to keep clear, an overstacked column).
- Refer to pieces as #N (e.g. #42) and to ranges as #N-M (e.g. #42-44); the app turns these into links, so use exactly this form and never "piece 42" or "moves 42 to 44".
- Plain text only: no markdown, no emoji.`;
