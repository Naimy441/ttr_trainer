// Canvas2D renderer: board, pieces, hold/next, particles and juice.
import type { ActivePiece, FX } from "../engine/engine";
import type { RatingIcon } from "../review/types";
import {
  BOARD_W,
  CELL_TO_PIECE,
  PIECE_COLORS,
  PieceType,
  SHAPES,
  VISIBLE_TOP,
} from "../engine/pieces";

export const CS = 34;
export const LW = 1270;
export const LH = 880;
export const BW = CS * 10;
export const BH = CS * 20;
export const BX = Math.round((LW - BW) / 2);
export const BY = 104;
export const PANEL_W = 172;
export const HOLD = { x: BX - 22 - PANEL_W, y: BY, w: PANEL_W, h: 132 };
export const NEXT = { x: BX + BW + 22, y: BY, w: PANEL_W, h: 486 };
/** Mobile: the canvas only covers the board plus the two spawn rows above it; hold/next live in the DOM. */
export const BOARD_CROP = { x: BX - 4, y: BY - CS * 2 - 4, w: BW + 8, h: BH + CS * 2 + 10 };
export type Crop = typeof BOARD_CROP;

export interface HintGhost {
  type: PieceType;
  x: number;
  y: number;
  rot: number;
  label?: string;
}

export interface RenderView {
  board: Uint8Array;
  piece: ActivePiece | null;
  ghostY: number;
  hold: PieceType | null;
  holdLocked: boolean;
  next: PieceType[];
  lockProgress: number;
  hint: HintGhost | null;
  hintStrong: boolean;
  dim: number;
  countdown: { text: string; p: number } | null;
  showGhost: boolean;
  /** 40L: lines still needed. A dashed gold finish line is drawn that many rows above the floor. */
  finishRows?: number | null;
  /** Post-game review annotations for the current piece. */
  review?: ReviewOverlay | null;
}

export interface ReviewOverlay {
  played: { cells: [number, number][]; color: string; icon: RatingIcon } | null;
  better: { cells: [number, number][]; type: PieceType | null; label: string } | null;
  fix: { cells: [number, number][]; type: PieceType | null; label: string } | null;
  holes: [number, number][];
  /** Look-ahead: where the next queue pieces go after this move (numbered from 2). */
  plan: { type: PieceType; cells: [number, number][]; n: number }[];
  marks: { x: number; y: number; kind: "hole" | "problem" | "target" | "idea"; label: string | null }[];
  columns: { x: number; kind: "well" | "keep-clear" | "overstacked" }[];
}

const MARK_COL: Record<string, string> = {
  hole: "229,55,42",
  problem: "240,138,60",
  target: "127,181,68",
  idea: "79,143,224",
};

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Label {
  text: string;
  color: string;
  anchor: Rect;
  prio: number;
}

export interface VisualOpts {
  ghost: number;
  grid: number;
  particles: number;
  bump: boolean;
  actionText: boolean;
  textSide: "left" | "right";
}

// ---------- colour helpers ----------
function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgb(c: [number, number, number], a = 1) {
  return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
}
function mix(c: [number, number, number], d: [number, number, number], t: number): [number, number, number] {
  return [c[0] + (d[0] - c[0]) * t, c[1] + (d[1] - c[1]) * t, c[2] + (d[2] - c[2]) * t];
}
const WHITE: [number, number, number] = [255, 255, 255];
const BLACK: [number, number, number] = [0, 0, 0];

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}


// ---------- particles ----------
const MAXP = 2400;
class Particles {
  x = new Float32Array(MAXP);
  y = new Float32Array(MAXP);
  vx = new Float32Array(MAXP);
  vy = new Float32Array(MAXP);
  life = new Float32Array(MAXP);
  max = new Float32Array(MAXP);
  size = new Float32Array(MAXP);
  grav = new Float32Array(MAXP);
  drag = new Float32Array(MAXP);
  color: string[] = new Array(MAXP).fill("#fff");
  n = 0;
  spawn(x: number, y: number, vx: number, vy: number, life: number, size: number, color: string, grav = 900, drag = 1.5) {
    let i = this.n;
    if (i >= MAXP) {
      i = (Math.random() * MAXP) | 0;
    } else this.n++;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.life[i] = life;
    this.max[i] = life;
    this.size[i] = size;
    this.color[i] = color;
    this.grav[i] = grav;
    this.drag[i] = drag;
  }
  update(dt: number) {
    for (let i = 0; i < this.n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const j = --this.n;
        this.x[i] = this.x[j];
        this.y[i] = this.y[j];
        this.vx[i] = this.vx[j];
        this.vy[i] = this.vy[j];
        this.life[i] = this.life[j];
        this.max[i] = this.max[j];
        this.size[i] = this.size[j];
        this.color[i] = this.color[j];
        this.grav[i] = this.grav[j];
        this.drag[i] = this.drag[j];
        i--;
        continue;
      }
      const d = Math.exp(-this.drag[i] * dt);
      this.vx[i] *= d;
      this.vy[i] = this.vy[i] * d + this.grav[i] * dt;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
    }
  }
  draw(ctx: CanvasRenderingContext2D) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < this.n; i++) {
      const k = this.life[i] / this.max[i];
      const s = this.size[i] * (0.4 + 0.6 * k);
      ctx.globalAlpha = Math.min(1, k * 1.6);
      ctx.fillStyle = this.color[i];
      ctx.fillRect(this.x[i] - s / 2, this.y[i] - s / 2, s, s);
    }
    ctx.restore();
  }
}

interface Flash {
  t0: number;
  dur: number;
  cells: [number, number][];
  color: string;
}
interface Trail {
  t0: number;
  cols: { x: number; y0: number; y1: number }[];
  color: [number, number, number];
}
interface RowFlash {
  t0: number;
  rows: number[];
  strength: number;
}
interface ActionText {
  t0: number;
  text: string;
  sub?: string;
  color: string;
  big: boolean;
}

export class Renderer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  scale = 1;
  dpr = 1;
  font = "sans-serif";
  displayFont = "sans-serif";
  private sprites = new Map<string, HTMLCanvasElement>();
  private boardBg: HTMLCanvasElement | null = null;
  private bgKey = "";
  particles = new Particles();
  private flashes: Flash[] = [];
  private trails: Trail[] = [];
  private rowFlashes: RowFlash[] = [];
  private texts: ActionText[] = [];
  bump = { x: 0, y: 0, vx: 0, vy: 0 };
  opts: VisualOpts = { ghost: 0.5, grid: 0.5, particles: 1, bump: true, actionText: true, textSide: "left" };
  onPulse: ((s: number) => void) | null = null;
  private time = 0;
  private lastPiece: ActivePiece | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: true })!;
  }

  /** Board-only crop (mobile) or null for the full desktop layout. */
  crop: Crop | null = null;

  resize(scale: number, dpr: number, crop: Crop | null = null) {
    this.scale = scale;
    this.dpr = dpr;
    this.crop = crop;
    const w = Math.round((crop ? crop.w : LW) * scale * dpr);
    const h = Math.round((crop ? crop.h : LH) * scale * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.sprites.clear();
    this.bgKey = "";
  }

  // ---------- sprites ----------
  private block(key: string, color: string, kind: "solid" | "ghost" = "solid"): HTMLCanvasElement {
    const id = key + kind;
    let c = this.sprites.get(id);
    if (c) return c;
    const px = Math.ceil(CS * this.scale * this.dpr);
    c = document.createElement("canvas");
    c.width = c.height = px;
    const g = c.getContext("2d")!;
    const s = px;
    const base = hexToRgb(color);
    if (kind === "solid") {
      // flat 2D tile: solid colour, hairline darker edge so neighbours read as separate cells
      g.fillStyle = color;
      g.fillRect(0, 0, s, s);
      const e = Math.max(1, Math.round(s * 0.045));
      g.fillStyle = rgb(mix(base, BLACK, 0.22), 0.9);
      g.fillRect(0, s - e, s, e);
      g.fillRect(s - e, 0, e, s);
      g.fillStyle = rgb(mix(base, WHITE, 0.18), 0.9);
      g.fillRect(0, 0, s, e);
      g.fillRect(0, 0, e, s);
    } else {
      g.fillStyle = rgb(base, 0.32);
      g.fillRect(0, 0, s, s);
    }
    this.sprites.set(id, c);
    return c;
  }

  private ensureBoardBg() {
    const key = `${this.scale}|${this.dpr}|${this.opts.grid}`;
    if (this.bgKey === key && this.boardBg) return;
    this.bgKey = key;
    const k = this.scale * this.dpr;
    const c = document.createElement("canvas");
    c.width = Math.ceil(BW * k);
    c.height = Math.ceil(BH * k);
    const g = c.getContext("2d")!;
    g.scale(k, k);
    const grad = g.createLinearGradient(0, 0, 0, BH);
    grad.addColorStop(0, "rgba(10,12,22,0.78)");
    grad.addColorStop(1, "rgba(6,7,14,0.9)");
    g.fillStyle = grad;
    g.fillRect(0, 0, BW, BH);
    if (this.opts.grid > 0) {
      g.strokeStyle = `rgba(255,255,255,${0.07 * this.opts.grid})`;
      g.lineWidth = 1 / k;
      g.beginPath();
      for (let x = 1; x < 10; x++) {
        g.moveTo(x * CS, 0);
        g.lineTo(x * CS, BH);
      }
      for (let y = 1; y < 20; y++) {
        g.moveTo(0, y * CS);
        g.lineTo(BW, y * CS);
      }
      g.stroke();
      g.fillStyle = `rgba(255,255,255,${0.1 * this.opts.grid})`;
      for (let x = 1; x < 10; x++) for (let y = 1; y < 20; y++) g.fillRect(x * CS - 1, y * CS - 1, 2, 2);
    }
    this.boardBg = c;
  }

  // ---------- coordinate helpers ----------
  cellX(x: number) {
    return BX + x * CS;
  }
  cellY(y: number) {
    return BY + (y - VISIBLE_TOP) * CS;
  }

  // ---------- fx ingestion ----------
  handleFx(f: FX, now: number) {
    const P = this.opts.particles;
    switch (f.t) {
      case "harddrop": {
        const color = hexToRgb(PIECE_COLORS[f.type]);
        const cols = new Map<number, { y0: number; y1: number }>();
        for (const [x, y] of f.cells) {
          const c = cols.get(x);
          const y1 = y + f.dist;
          if (!c) cols.set(x, { y0: y, y1 });
          else {
            c.y0 = Math.min(c.y0, y);
            c.y1 = Math.max(c.y1, y1);
          }
        }
        if (f.dist > 0)
          this.trails.push({ t0: now, cols: [...cols].map(([x, v]) => ({ x, ...v })), color });
        if (this.opts.bump) this.bump.vy += Math.min(340, 110 + f.dist * 11);
        if (P > 0) {
          for (const [x, v] of cols) {
            const px = this.cellX(x) + CS / 2;
            const py = this.cellY(v.y1) + CS;
            const n = Math.round((3 + Math.min(f.dist, 16) * 0.35) * P);
            for (let i = 0; i < n; i++) {
              this.particles.spawn(
                px + (Math.random() - 0.5) * CS,
                py - 2,
                (Math.random() - 0.5) * 260,
                -Math.random() * 260 - 40,
                0.35 + Math.random() * 0.35,
                2 + Math.random() * 3,
                rgb(mix(color, WHITE, 0.45)),
                1100,
                2.5
              );
            }
          }
        }
        break;
      }
      case "lock":
        this.flashes.push({ t0: now, dur: 0.16, cells: f.cells, color: "255,255,255" });
        break;
      case "wall":
        if (this.opts.bump) this.bump.vx += f.dir * 70;
        break;
      case "clear": {
        const strength = f.pc ? 1.6 : f.lines >= 4 || f.spin !== "none" ? 1.1 : 0.5 + f.lines * 0.12;
        this.rowFlashes.push({ t0: now, rows: f.rows, strength });
        if (this.opts.bump) this.bump.vy += 60 * strength;
        this.onPulse?.(strength);
        if (P > 0) {
          f.rows.forEach((row, ri) => {
            const cells = f.rowCells[ri];
            for (let x = 0; x < BOARD_W; x++) {
              const k = CELL_TO_PIECE[cells[x]];
              const col = hexToRgb(PIECE_COLORS[k ?? "g"]);
              const cx = this.cellX(x) + CS / 2;
              const cy = this.cellY(row) + CS / 2;
              const n = Math.round((f.lines >= 4 || f.spin !== "none" ? 9 : 5) * P);
              const spread = (x - 4.5) / 4.5;
              for (let i = 0; i < n; i++) {
                const a = Math.random() * Math.PI * 2;
                const sp = 80 + Math.random() * 380 * strength;
                this.particles.spawn(
                  cx + (Math.random() - 0.5) * CS,
                  cy + (Math.random() - 0.5) * CS,
                  Math.cos(a) * sp + spread * 160,
                  Math.sin(a) * sp - 140,
                  0.5 + Math.random() * 0.6,
                  3 + Math.random() * 5,
                  rgb(mix(col, WHITE, Math.random() * 0.5)),
                  700,
                  1.8
                );
              }
            }
          });
        }
        if (this.opts.actionText) {
          const names = ["", "SINGLE", "DOUBLE", "TRIPLE", "QUAD"];
          let text = names[f.lines] ?? `${f.lines} LINES`;
          let color = "#e8ecff";
          if (f.spin === "full") {
            text = `T-SPIN ${names[f.lines]}`;
            color = "#d58bff";
          } else if (f.spin === "mini") {
            text = `T-SPIN MINI ${names[f.lines]}`;
            color = "#c79bff";
          } else if (f.lines >= 4) color = "#6ff3e4";
          const subs: string[] = [];
          if (f.b2b > 0) subs.push(`B2B ×${f.b2b}`);
          if (f.combo > 0) subs.push(`${f.combo} COMBO`);
          if (f.lines > 0 && (f.lines >= 2 || f.spin !== "none" || f.combo > 0 || f.b2b > 0))
            this.pushText(text, subs.join("  ·  "), color, f.lines >= 4 || f.spin !== "none");
          if (f.pc) this.pushText("ALL CLEAR", "", "#ffe27a", true);
        }
        break;
      }
      case "levelup":
        if (this.opts.actionText) this.pushText(`LEVEL ${f.level}`, "", "#9fd8ff", false);
        break;
    }
  }

  pushText(text: string, sub: string, color: string, big: boolean) {
    this.texts.push({ t0: this.time, text, sub, color, big });
    if (this.texts.length > 3) this.texts.shift();
  }

  wrong(cells: [number, number][]) {
    this.flashes.push({ t0: this.time, dur: 0.9, cells, color: "255,70,90" });
    if (this.opts.bump) this.bump.vx += 160;
  }
  good(cells: [number, number][]) {
    this.flashes.push({ t0: this.time, dur: 0.35, cells, color: "120,255,190" });
  }

  clearEffects() {
    this.flashes = [];
    this.trails = [];
    this.rowFlashes = [];
    this.texts = [];
    this.particles.n = 0;
  }

  // ---------- frame ----------
  draw(v: RenderView, now: number, dt: number) {
    this.time = now;
    const ctx = this.ctx;
    const k = this.scale * this.dpr;
    // physics
    const b = this.bump;
    const K = 700,
      C = 26;
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      b.vx += (-K * b.x - C * b.vx) * h;
      b.vy += (-K * b.y - C * b.vy) * h;
      b.x += b.vx * h;
      b.y += b.vy * h;
    }
    this.particles.update(dt);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const cr = this.crop;
    ctx.setTransform(k, 0, 0, k, cr ? -cr.x * k : 0, cr ? -cr.y * k : 0);
    ctx.imageSmoothingEnabled = true;

    ctx.save();
    ctx.translate(b.x, b.y);
    this.drawBoard(v, now);
    if (!cr) {
      this.drawHold(v);
      this.drawNext(v);
    }
    ctx.restore();

    this.particles.draw(ctx);
    this.drawTexts(now);
    if (v.countdown) this.drawCountdown(v.countdown);
  }

  private drawPieceCells(type: PieceType, cells: [number, number][], alpha = 1, kind: "solid" | "ghost" = "solid") {
    const ctx = this.ctx;
    const spr = this.block(type, PIECE_COLORS[type], kind);
    ctx.globalAlpha = alpha;
    for (const [x, y] of cells) {
      ctx.drawImage(spr, this.cellX(x), this.cellY(y), CS, CS);
    }
    ctx.globalAlpha = 1;
  }

  private drawBoard(v: RenderView, now: number) {
    const ctx = this.ctx;
    this.ensureBoardBg();

    // danger detection
    let top = 40;
    for (let i = 0; i < v.board.length; i++)
      if (v.board[i]) {
        top = Math.floor(i / BOARD_W);
        break;
      }
    const height = 40 - top;
    const danger = Math.max(0, Math.min(1, (height - 14) / 5));

    // soft outer glow
    ctx.save();
    ctx.shadowColor = danger > 0 ? `rgba(255,60,80,${0.35 + 0.25 * Math.sin(now * 8) * danger})` : "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 40;
    ctx.fillStyle = "rgba(0,0,0,0.4)";
    ctx.fillRect(BX, BY, BW, BH);
    ctx.restore();
    ctx.drawImage(this.boardBg!, BX, BY, BW, BH);
    if (danger > 0) {
      const g = ctx.createLinearGradient(0, BY, 0, BY + BH);
      g.addColorStop(0, `rgba(255,40,70,${0.22 * danger})`);
      g.addColorStop(0.5, "rgba(255,40,70,0)");
      ctx.fillStyle = g;
      ctx.fillRect(BX, BY, BW, BH);
    }

    // stack
    for (let y = VISIBLE_TOP - 4; y < 40; y++) {
      for (let x = 0; x < BOARD_W; x++) {
        const c = v.board[y * BOARD_W + x];
        if (!c) continue;
        const key = CELL_TO_PIECE[c]!;
        ctx.drawImage(this.block(key, PIECE_COLORS[key]), this.cellX(x), this.cellY(y), CS, CS);
      }
    }
    if (v.dim > 0) {
      ctx.fillStyle = `rgba(6,8,14,${0.35 * v.dim})`;
      ctx.fillRect(BX, BY, BW, BH);
    }

    // 40L finish line
    if (v.finishRows != null && v.finishRows > 0 && v.finishRows <= 20) {
      const y = this.cellY(40 - v.finishRows);
      ctx.save();
      ctx.strokeStyle = "rgba(255,211,77,0.85)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(BX, y);
      ctx.lineTo(BX + BW, y);
      ctx.stroke();
      ctx.restore();
    }

    // row flashes
    this.rowFlashes = this.rowFlashes.filter((r) => now - r.t0 < 0.35);
    for (const r of this.rowFlashes) {
      const p = (now - r.t0) / 0.35;
      const a = (1 - p) * 0.85;
      for (const row of r.rows) {
        const y = this.cellY(row);
        const w = BW * Math.min(1, 0.3 + p * 2.2);
        const g = ctx.createLinearGradient(BX, 0, BX + BW, 0);
        g.addColorStop(0, "rgba(255,255,255,0)");
        g.addColorStop(0.5, `rgba(255,255,255,${a})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.fillRect(BX + (BW - w) / 2, y + CS * 0.5 * p * 0.6, w, CS * (1 - p * 0.6));
      }
    }

    // trails
    this.trails = this.trails.filter((t) => now - t.t0 < 0.22);
    for (const t of this.trails) {
      const p = (now - t.t0) / 0.22;
      for (const c of t.cols) {
        const x = this.cellX(c.x);
        const y0 = Math.max(this.cellY(c.y0), BY - CS * 2);
        const y1 = this.cellY(c.y1) + CS;
        const g = ctx.createLinearGradient(0, y0, 0, y1);
        g.addColorStop(0, rgb(t.color, 0));
        g.addColorStop(1, rgb(mix(t.color, WHITE, 0.3), 0.42 * (1 - p)));
        ctx.fillStyle = g;
        const shrink = CS * 0.18 * p;
        ctx.fillRect(x + shrink, y0, CS - shrink * 2, y1 - y0);
      }
    }

    if (v.review) this.drawReviewUnder(v.review, now);

    // coach hint ghost
    if (v.hint) {
      const hcells = SHAPES[v.hint.type][v.hint.rot].map(([dx, dy]) => [v.hint!.x + dx, v.hint!.y + dy] as [number, number]);
      const pulse = 0.55 + 0.45 * Math.sin(now * 5);
      const col = v.hintStrong ? "255,214,102" : "140,200,255";
      ctx.save();
      ctx.shadowColor = `rgba(${col},${0.8 * pulse})`;
      ctx.shadowBlur = 16;
      for (const [x, y] of hcells) {
        const px = this.cellX(x),
          py = this.cellY(y);
        ctx.fillStyle = `rgba(${col},${0.12 + 0.12 * pulse})`;
        ctx.fillRect(px + 2, py + 2, CS - 4, CS - 4);
        ctx.strokeStyle = `rgba(${col},${0.6 + 0.4 * pulse})`;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.lineDashOffset = -now * 18;
        ctx.strokeRect(px + 3, py + 3, CS - 6, CS - 6);
      }
      ctx.restore();
      if (v.hint.label) {
        const minY = Math.min(...hcells.map((c) => c[1]));
        const xs = hcells.map((c) => c[0]);
        const cx = this.cellX((Math.min(...xs) + Math.max(...xs) + 1) / 2);
        ctx.font = `600 13px ${this.displayFont}`;
        ctx.textAlign = "center";
        ctx.fillStyle = `rgba(${col},0.95)`;
        ctx.fillText(v.hint.label, cx, this.cellY(minY) - 7);
      }
    }

    // ghost & active piece
    const p = v.piece;
    if (p) {
      const cells = SHAPES[p.type][p.rot].map(([dx, dy]) => [p.x + dx, p.y + dy] as [number, number]);
      if (v.showGhost && this.opts.ghost > 0 && v.ghostY !== p.y) {
        const gcells = cells.map(([x, y]) => [x, y - p.y + v.ghostY] as [number, number]);
        this.drawPieceCells(p.type, gcells, Math.min(1, this.opts.ghost * 1.6), "ghost");
      }
      this.drawPieceCells(p.type, cells, 1);
      if (v.lockProgress > 0) {
        ctx.fillStyle = `rgba(0,0,0,${0.38 * v.lockProgress})`;
        for (const [x, y] of cells) ctx.fillRect(this.cellX(x) + 1, this.cellY(y) + 1, CS - 2, CS - 2);
      }
      this.lastPiece = p;
    }

    if (v.review) this.drawReviewOver(v.review, now);

    // flashes
    this.flashes = this.flashes.filter((f) => now - f.t0 < f.dur);
    for (const f of this.flashes) {
      const a = 1 - (now - f.t0) / f.dur;
      ctx.fillStyle = `rgba(${f.color},${(f.dur > 0.5 ? 0.6 : 0.5) * a})`;
      for (const [x, y] of f.cells) {
        const px = this.cellX(x),
          py = this.cellY(y);
        ctx.fillRect(px + 1, py + 1, CS - 2, CS - 2);
        if (f.dur > 0.5) {
          ctx.strokeStyle = `rgba(255,255,255,${0.8 * a})`;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(px + 9, py + 9);
          ctx.lineTo(px + CS - 9, py + CS - 9);
          ctx.moveTo(px + CS - 9, py + 9);
          ctx.lineTo(px + 9, py + CS - 9);
          ctx.stroke();
        }
      }
    }

    // frame
    ctx.save();
    const frameCol = danger > 0 ? `rgba(255,${120 - 60 * danger},${140 - 60 * danger},0.9)` : "rgba(220,228,255,0.75)";
    ctx.strokeStyle = frameCol;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(BX - 1.5, BY);
    ctx.lineTo(BX - 1.5, BY + BH + 1.5);
    ctx.lineTo(BX + BW + 1.5, BY + BH + 1.5);
    ctx.lineTo(BX + BW + 1.5, BY);
    ctx.stroke();
    ctx.restore();
  }

  // ---------- review overlays ----------
  // Layering: column tints → better/fix ghosts → holes → Claude's marks → played outline → badge → labels.
  // Labels are laid out last with collision avoidance so nothing overlaps.

  private unionPath(cells: [number, number][], inset: number): Path2D {
    const set = new Set(cells.map(([x, y]) => `${x},${y}`));
    const has = (x: number, y: number) => set.has(`${x},${y}`);
    const p = new Path2D();
    for (const [x, y] of cells) {
      if (y < VISIBLE_TOP - 2) continue;
      const X0 = this.cellX(x),
        Y0 = this.cellY(y),
        X1 = X0 + CS,
        Y1 = Y0 + CS;
      const l = X0 + inset,
        r = X1 - inset,
        t = Y0 + inset,
        b = Y1 - inset;
      const L = has(x - 1, y) ? X0 : l,
        R = has(x + 1, y) ? X1 : r,
        T = has(x, y - 1) ? Y0 : t,
        B = has(x, y + 1) ? Y1 : b;
      if (!has(x, y - 1)) {
        p.moveTo(L, t);
        p.lineTo(R, t);
      }
      if (!has(x, y + 1)) {
        p.moveTo(L, b);
        p.lineTo(R, b);
      }
      if (!has(x - 1, y)) {
        p.moveTo(l, T);
        p.lineTo(l, B);
      }
      if (!has(x + 1, y)) {
        p.moveTo(r, T);
        p.lineTo(r, B);
      }
    }
    return p;
  }

  private boxOf(cells: [number, number][]): Rect {
    let x0 = 1e9,
      y0 = 1e9,
      x1 = -1e9,
      y1 = -1e9;
    for (const [x, y] of cells) {
      x0 = Math.min(x0, this.cellX(x));
      y0 = Math.min(y0, this.cellY(y));
      x1 = Math.max(x1, this.cellX(x) + CS);
      y1 = Math.max(y1, this.cellY(y) + CS);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  private ghost(cells: [number, number][], type: PieceType | null, rgbCol: string, now: number) {
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(now * 3.2);
    ctx.save();
    // piece-coloured translucent body so it reads as "a piece goes here"
    if (type) {
      const spr = this.block(type, PIECE_COLORS[type]);
      ctx.globalAlpha = 0.28 + 0.1 * pulse;
      for (const [x, y] of cells) ctx.drawImage(spr, this.cellX(x), this.cellY(y), CS, CS);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = `rgba(${rgbCol},${0.1 + 0.06 * pulse})`;
    for (const [x, y] of cells) ctx.fillRect(this.cellX(x), this.cellY(y), CS, CS);
    ctx.shadowColor = `rgba(${rgbCol},0.9)`;
    ctx.shadowBlur = 10;
    ctx.strokeStyle = `rgba(${rgbCol},1)`;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    ctx.setLineDash([7, 4]);
    ctx.lineDashOffset = -now * 14;
    ctx.stroke(this.unionPath(cells, 1.5));
    ctx.restore();
  }

  private drawReviewUnder(r: ReviewOverlay, now: number) {
    const ctx = this.ctx;
    for (const c of r.columns) {
      const x = this.cellX(c.x);
      const col = c.kind === "well" ? "63,214,200" : c.kind === "keep-clear" ? "232,185,35" : "229,55,42";
      const g = ctx.createLinearGradient(0, BY, 0, BY + BH);
      if (c.kind === "overstacked") {
        g.addColorStop(0, `rgba(${col},0.2)`);
        g.addColorStop(0.6, `rgba(${col},0)`);
      } else {
        g.addColorStop(0, `rgba(${col},0)`);
        g.addColorStop(1, `rgba(${col},0.2)`);
      }
      ctx.fillStyle = g;
      ctx.fillRect(x, BY, CS, BH);
      // marker under the floor instead of a label inside the board
      ctx.fillStyle = `rgba(${col},0.95)`;
      roundRect(ctx, x + 4, BY + BH + 5, CS - 8, 3, 1.5);
      ctx.fill();
    }
    for (const p of r.plan) {
      ctx.save();
      const spr = this.block(p.type, PIECE_COLORS[p.type]);
      ctx.globalAlpha = 0.2;
      for (const [x, y] of p.cells) ctx.drawImage(spr, this.cellX(x), this.cellY(y), CS, CS);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "rgba(225,232,255,0.55)";
      ctx.lineWidth = 1.5;
      ctx.lineJoin = "round";
      ctx.setLineDash([3, 4]);
      ctx.stroke(this.unionPath(p.cells, 2.5));
      ctx.restore();
    }
    if (r.better) this.ghost(r.better.cells, r.better.type, "127,181,68", now);
    if (r.fix) this.ghost(r.fix.cells, r.fix.type, "79,143,224", now);
  }

  private drawReviewOver(r: ReviewOverlay, now: number) {
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(now * 3.2);
    const labels: Label[] = [];
    const obstacles: Rect[] = [];

    // holes: one hatched capsule per vertical run instead of a circle per cell
    const byCol = new Map<number, number[]>();
    for (const [x, y] of r.holes) byCol.set(x, [...(byCol.get(x) ?? []), y]);
    const runs: Rect[] = [];
    for (const [x, ys] of byCol) {
      ys.sort((a, b) => a - b);
      let s = ys[0],
        prev = ys[0];
      const flush = () => runs.push({ x: this.cellX(x) + 3, y: this.cellY(s) + 3, w: CS - 6, h: (prev - s + 1) * CS - 6 });
      for (const y of ys.slice(1)) {
        if (y === prev + 1) prev = y;
        else {
          flush();
          s = prev = y;
        }
      }
      flush();
    }
    for (const b of runs) {
      ctx.save();
      roundRect(ctx, b.x, b.y, b.w, b.h, 6);
      ctx.fillStyle = `rgba(229,55,42,${0.18 + 0.1 * pulse})`;
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = "rgba(255,120,105,0.45)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let k = -b.h; k < b.w + b.h; k += 8) {
        ctx.moveTo(b.x + k, b.y);
        ctx.lineTo(b.x + k - b.h, b.y + b.h);
      }
      ctx.stroke();
      ctx.restore();
      ctx.save();
      roundRect(ctx, b.x, b.y, b.w, b.h, 6);
      ctx.strokeStyle = "rgba(255,105,90,0.95)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
    if (runs.length) {
      const top = runs.reduce((a, b) => (b.y < a.y ? b : a));
      const n = r.holes.length;
      labels.push({ text: n === 1 ? "HOLE" : `${n} HOLES`, color: "#e5372a", anchor: top, prio: 2 });
    }

    // Claude's marks (skip ones that just repeat an engine hole)
    const holeSet = new Set(r.holes.map(([x, y]) => `${x},${y}`));
    for (const m of r.marks) {
      const col = MARK_COL[m.kind];
      const b = { x: this.cellX(m.x) + 3, y: this.cellY(m.y) + 3, w: CS - 6, h: CS - 6 };
      if (!(m.kind === "hole" && holeSet.has(`${m.x},${m.y}`))) {
        ctx.save();
        ctx.shadowColor = `rgba(${col},0.8)`;
        ctx.shadowBlur = 8;
        ctx.strokeStyle = `rgba(${col},${0.8 + 0.2 * pulse})`;
        ctx.lineWidth = 2;
        roundRect(ctx, b.x, b.y, b.w, b.h, 6);
        ctx.stroke();
        ctx.restore();
      }
      if (m.label) labels.push({ text: m.label.toUpperCase(), color: `rgb(${col})`, anchor: b, prio: 3 });
    }

    // what was played
    let badge: { x: number; y: number } | null = null;
    if (r.played) {
      ctx.save();
      ctx.shadowColor = r.played.color;
      ctx.shadowBlur = 14;
      ctx.strokeStyle = r.played.color;
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.stroke(this.unionPath(r.played.cells, 1.5));
      ctx.restore();
      const b = this.boxOf(r.played.cells);
      obstacles.push(b);
      badge = { x: Math.min(BX + BW - 13, b.x + b.w - 1), y: Math.max(BY + 13, b.y + 1) };
    }

    if (r.better) {
      const b = this.boxOf(r.better.cells);
      obstacles.push(b);
      labels.push({ text: r.better.label, color: "#7fb544", anchor: b, prio: 0 });
    }
    if (r.fix) {
      const b = this.boxOf(r.fix.cells);
      obstacles.push(b);
      labels.push({ text: r.fix.label, color: "#4f8fe0", anchor: b, prio: 1 });
    }

    // plan step numbers
    for (const p of r.plan) {
      const top = p.cells.reduce((a, c) => (c[1] < a[1] || (c[1] === a[1] && c[0] < a[0]) ? c : a));
      const x = this.cellX(top[0]) + CS / 2,
        y = this.cellY(top[1]) + CS / 2;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(14,16,24,0.92)";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = PIECE_COLORS[p.type];
      ctx.stroke();
      ctx.fillStyle = "#eef1f8";
      ctx.font = `700 11px ${this.font}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(p.n), x, y + 0.5);
      ctx.restore();
      obstacles.push({ x: x - 10, y: y - 10, w: 20, h: 20 });
    }

    if (badge && r.played) {
      this.badge(badge.x, badge.y, 12, r.played.color, r.played.icon);
      obstacles.push({ x: badge.x - 13, y: badge.y - 13, w: 26, h: 26 });
    }
    this.layoutLabels(labels, obstacles);
  }

  badge(x: number, y: number, rad: number, color: string, icon: RatingIcon) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 8;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(10,11,16,0.9)";
    ctx.stroke();
    const k = rad / 12;
    ctx.translate(x - 12 * k, y - 12 * k);
    ctx.scale(k, k);
    const p = new Path2D(icon.path);
    if (icon.stroke) {
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = icon.width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke(p);
    } else {
      ctx.fillStyle = "#fff";
      ctx.fill(p);
    }
    ctx.restore();
  }

  /** Places pill labels next to their anchors without overlapping each other, the badge or highlighted pieces. */
  private layoutLabels(labels: Label[], obstacles: Rect[]) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `700 10.5px ${this.displayFont}`;
    ctx.letterSpacing = "1px";
    const H = 16;
    const placed: Rect[] = [];
    const hit = (a: Rect, b: Rect) => a.x < b.x + b.w + 2 && b.x < a.x + a.w + 2 && a.y < b.y + b.h + 2 && b.y < a.y + a.h + 2;
    const inBoard = (a: Rect) => a.x >= BX + 2 && a.x + a.w <= BX + BW - 2 && a.y >= BY + 2 && a.y + a.h <= BY + BH - 2;
    const clampX = (x: number, w: number) => Math.max(BX + 3, Math.min(BX + BW - w - 3, x));
    labels.sort((a, b) => a.prio - b.prio);
    for (const l of labels) {
      const w = ctx.measureText(l.text).width + 10;
      const a = l.anchor;
      const cx = a.x + a.w / 2;
      const cands: Rect[] = [
        { x: clampX(cx - w / 2, w), y: a.y - H - 4, w, h: H },
        { x: clampX(cx - w / 2, w), y: a.y + a.h + 4, w, h: H },
        { x: a.x - w - 5, y: a.y + a.h / 2 - H / 2, w, h: H },
        { x: a.x + a.w + 5, y: a.y + a.h / 2 - H / 2, w, h: H },
      ];
      for (let k = 1; k <= 6; k++) cands.push({ x: clampX(cx - w / 2, w), y: a.y - H - 4 - k * (H + 4), w, h: H });
      for (let k = 1; k <= 4; k++) cands.push({ x: clampX(cx - w / 2, w), y: a.y + a.h + 4 + k * (H + 4), w, h: H });
      const ok = (c: Rect, strict: boolean) => inBoard(c) && !placed.some((p) => hit(p, c)) && (!strict || !obstacles.some((o) => hit(o, c)));
      let spot = cands.find((c) => ok(c, true)) ?? cands.find((c) => ok(c, false));
      if (!spot) spot = { ...cands[0], y: Math.max(BY + 2, cands[0].y) };
      placed.push(spot);
      // leader line when the label had to move away from its anchor
      const near = Math.abs(spot.y + H / 2 - (a.y + a.h / 2)) < a.h / 2 + H + 8 && Math.abs(spot.x + w / 2 - cx) < a.w / 2 + w;
      if (!near) {
        ctx.strokeStyle = l.color;
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(spot.x + w / 2, spot.y + (spot.y < a.y ? H : 0));
        ctx.lineTo(cx, spot.y < a.y ? a.y : a.y + a.h);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      roundRect(ctx, spot.x, spot.y, w, H, 3);
      ctx.fillStyle = l.color;
      ctx.fill();
      ctx.fillStyle = "#0b0c10";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(l.text, spot.x + 5, spot.y + 8.5);
    }
    ctx.restore();
  }

  private panel(x: number, y: number, w: number, h: number, label: string) {
    const ctx = this.ctx;
    ctx.save();
    roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
    ctx.fillStyle = "rgba(13,14,19,0.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.09)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "rgba(133,138,153,1)";
    ctx.font = `600 11px ${this.displayFont}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.letterSpacing = "2px";
    ctx.fillText(label, x + 14, y + 12);
    ctx.letterSpacing = "0px";
    ctx.restore();
  }

  private drawMini(type: PieceType, cx: number, cy: number, cs: number, alpha = 1, gray = false) {
    const ctx = this.ctx;
    const cells = SHAPES[type][0];
    let minX = 9,
      maxX = 0,
      minY = 9,
      maxY = 0;
    for (const [x, y] of cells) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const w = (maxX - minX + 1) * cs,
      h = (maxY - minY + 1) * cs;
    const spr = gray ? this.block("g", PIECE_COLORS.g) : this.block(type, PIECE_COLORS[type]);
    ctx.globalAlpha = alpha;
    for (const [x, y] of cells) ctx.drawImage(spr, cx - w / 2 + (x - minX) * cs, cy - h / 2 + (y - minY) * cs, cs, cs);
    ctx.globalAlpha = 1;
  }

  private drawHold(v: RenderView) {
    const { x, y, w, h } = HOLD;
    this.panel(x, y, w, h, "HOLD");
    if (v.hold) this.drawMini(v.hold, x + w / 2, y + 36 + (h - 36) / 2, 26, v.holdLocked ? 0.5 : 1, v.holdLocked);
  }

  private drawNext(v: RenderView) {
    const { x, y, w } = NEXT;
    const n = Math.min(v.next.length, 5);
    const h = 40 + n * 88;
    this.panel(x, y, w, h, "NEXT");
    for (let i = 0; i < n; i++) {
      const cs = i === 0 ? 28 : 24;
      this.drawMini(v.next[i], x + w / 2, y + 40 + 44 + i * 88, cs, i === 0 ? 1 : 0.92);
    }
  }

  private drawTexts(now: number) {
    if (!this.opts.actionText) return;
    const ctx = this.ctx;
    this.texts = this.texts.filter((t) => now - t.t0 < 1.8);
    const right = this.opts.textSide === "right";
    // mobile: no side columns, so action text floats centered over the top of the board
    const center = !!this.crop;
    let yy = center ? BY + CS * 3.2 : right ? NEXT.y + 40 + 5 * 88 + 44 : HOLD.y + HOLD.h + 62;
    ctx.save();
    ctx.textAlign = center ? "center" : right ? "left" : "right";
    ctx.textBaseline = "middle";
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      const age = now - t.t0;
      const a = age < 1.3 ? 1 : 1 - (age - 1.3) / 0.5;
      const pop = age < 0.12 ? 1.25 - (age / 0.12) * 0.25 : 1;
      const slide = Math.max(0, 1 - age / 0.12) * 16;
      const x = center ? BX + BW / 2 : right ? NEXT.x + 2 + slide : BX - 26 - slide;
      ctx.globalAlpha = Math.max(0, a);
      ctx.save();
      ctx.translate(x, yy);
      ctx.scale(pop, pop);
      ctx.shadowColor = "rgba(0,0,0,0.75)";
      ctx.shadowBlur = 10;
      ctx.fillStyle = t.color;
      ctx.font = `700 ${t.big ? 30 : 22}px ${this.displayFont}`;
      ctx.fillText(t.text, 0, 0);
      if (t.sub) {
        ctx.shadowBlur = 0;
        ctx.font = `600 14px ${this.displayFont}`;
        ctx.fillStyle = "rgba(236,238,243,0.85)";
        ctx.fillText(t.sub, 0, t.big ? 26 : 20);
      }
      ctx.restore();
      yy += t.sub ? 64 : 46;
    }
    ctx.restore();
  }

  private drawCountdown(c: { text: string; p: number }) {
    const ctx = this.ctx;
    ctx.save();
    const s = 1 + (1 - Math.min(1, c.p * 3)) * 0.35;
    ctx.globalAlpha = c.p < 0.8 ? 1 : 1 - (c.p - 0.8) / 0.2;
    ctx.translate(BX + BW / 2, BY + BH * 0.4);
    ctx.scale(s, s);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${c.text.length > 2 ? 64 : 110}px ${this.displayFont}`;
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 20;
    ctx.fillStyle = "rgba(240,244,255,0.95)";
    ctx.fillText(c.text, 0, 0);
    ctx.restore();
  }
}
