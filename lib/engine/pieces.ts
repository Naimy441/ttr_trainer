// Piece definitions, SRS+ (TETR.IO flavoured) rotation system.
// Internal coordinates are y-DOWN: row 0 is the top of the 40-row matrix.

export type PieceType = "z" | "l" | "o" | "s" | "i" | "j" | "t";
export const PIECE_ORDER: PieceType[] = ["z", "l", "o", "s", "i", "j", "t"];

/** Cell values stored in the board. 0 = empty. */
export const CELL: Record<PieceType | "g", number> = { z: 1, l: 2, o: 3, s: 4, i: 5, j: 6, t: 7, g: 8 };
export const CELL_TO_PIECE: (PieceType | "g" | null)[] = [null, "z", "l", "o", "s", "i", "j", "t", "g"];

const BASE: Record<PieceType, number[][]> = {
  z: [[1, 1, 0], [0, 1, 1], [0, 0, 0]],
  l: [[0, 0, 1], [1, 1, 1], [0, 0, 0]],
  o: [[1, 1], [1, 1]],
  s: [[0, 1, 1], [1, 1, 0], [0, 0, 0]],
  i: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]],
  j: [[1, 0, 0], [1, 1, 1], [0, 0, 0]],
  t: [[0, 1, 0], [1, 1, 1], [0, 0, 0]],
};

function rotCW(m: number[][]): number[][] {
  const n = m.length;
  const out = m.map((r) => r.slice());
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) out[r][c] = m[n - 1 - c][r];
  return out;
}

/** SHAPES[type][rot] = list of [dx, dy] (y-down) relative to the bounding box top-left. */
export const SHAPES: Record<PieceType, [number, number][][]> = {} as never;
export const BOX: Record<PieceType, number> = {} as never;
for (const p of PIECE_ORDER) {
  let m = BASE[p];
  BOX[p] = m.length;
  const rots: [number, number][][] = [];
  for (let r = 0; r < 4; r++) {
    const cells: [number, number][] = [];
    for (let y = 0; y < m.length; y++) for (let x = 0; x < m.length; x++) if (m[y][x]) cells.push([x, y]);
    rots.push(cells);
    m = rotCW(m);
  }
  SHAPES[p] = rots;
}

// Kick tables in the conventional y-UP notation; converted to y-down below.
type K = [number, number][];
const JLSTZ: Record<string, K> = {
  "01": [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  "10": [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  "12": [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  "21": [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  "23": [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  "32": [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  "30": [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  "03": [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};
// SRS+ symmetric I kicks
const I_KICKS: Record<string, K> = {
  "01": [[0, 0], [1, 0], [-2, 0], [-2, -1], [1, 2]],
  "10": [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
  "12": [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
  "21": [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  "23": [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  "32": [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  "30": [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  "03": [[0, 0], [-1, 0], [2, 0], [2, -1], [-1, 2]],
};
// TETR.IO 180 kicks
const K180: Record<string, K> = {
  "02": [[0, 0], [0, 1], [1, 1], [-1, 1], [1, 0], [-1, 0]],
  "20": [[0, 0], [0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0]],
  "13": [[0, 0], [1, 0], [1, 2], [1, 1], [0, 2], [0, 1]],
  "31": [[0, 0], [-1, 0], [-1, 2], [-1, 1], [0, 2], [0, 1]],
};

const flip = (k: K): K => k.map(([x, y]) => [x, -y] as [number, number]);
const conv = (t: Record<string, K>) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, flip(v)]));
const JLSTZ_D = conv(JLSTZ);
const I_D = conv(I_KICKS);
const K180_D = conv(K180);

export function getKicks(p: PieceType, from: number, to: number): K {
  const key = `${from}${to}`;
  if (p === "o") return [[0, 0]];
  if ((from + 2) % 4 === to) return K180_D[key];
  return p === "i" ? I_D[key] : JLSTZ_D[key];
}

export const BOARD_W = 10;
export const BOARD_H = 40;
export const VISIBLE_H = 20;
/** First visible row index (rows above are buffer). */
export const VISIBLE_TOP = BOARD_H - VISIBLE_H;

export function spawnPos(p: PieceType): { x: number; y: number } {
  return { x: p === "o" ? 4 : 3, y: VISIBLE_TOP - 2 };
}

export const PIECE_COLORS: Record<PieceType | "g", string> = {
  z: "#ef4f5f",
  l: "#f59342",
  o: "#f5cf4a",
  s: "#7bd84a",
  i: "#3fd6c8",
  j: "#5b6cf0",
  t: "#b955e8",
  g: "#5e6470",
};
