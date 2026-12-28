import { DEFAULT_HANDLING, GameKey, Handling } from "./engine/engine";

export type Action = GameKey | "retry" | "menu" | "undo" | "redo" | "hint";

export type BgTheme =
  | "dusk"
  | "aurora"
  | "abyss"
  | "nebula"
  | "daybreak"
  | "blossom"
  | "lagoon"
  | "glacier"
  | "fireflies"
  | "storm"
  | "off";
export type BgSetting = BgTheme | "cycle";
export const BG_THEMES: { id: BgTheme; label: string }[] = [
  { id: "dusk", label: "Dusk" },
  { id: "daybreak", label: "Daybreak" },
  { id: "fireflies", label: "Fireflies" },
  { id: "abyss", label: "Abyss" },
  { id: "blossom", label: "Blossom" },
  { id: "storm", label: "Storm" },
  { id: "aurora", label: "Aurora" },
  { id: "lagoon", label: "Lagoon" },
  { id: "nebula", label: "Nebula" },
  { id: "glacier", label: "Glacier" },
];

export interface Settings {
  handling: Handling;
  keys: Record<GameKey | "retry" | "hint", string[]>;
  volume: number; // 0..1
  bg: BgSetting;
  bgIntensity: number; // 0..1
  particles: number; // 0..1
  boardBump: boolean;
  ghost: number; // 0..1
  grid: number; // 0..1
  countdown: boolean;
  allowUndo: boolean; // undo/redo shortcuts and the two-finger swipe
  actionText: boolean;
  actionTextSide: "left" | "right";
  username: string;
  coachAutoHint: number; // misses before auto hint, 0 = never
  coachGhost: boolean; // always show pro ghost
  coachKeys: boolean; // show optimal key sequence with hints
  finesseMode: boolean; // reject placements that used extra key presses
  burstMode: boolean; // play in bursts of the visible queue, the game frozen in between
  coachPace: number; // coach piece timer in pieces per second, 0 = off
  touchSens: number; // touch: horizontal drag sensitivity (1 = one cell of finger travel per cell)
  touchFlick: number; // touch: downward speed (px/ms) that counts as a hard-drop flick
  touchWallFlick: number; // touch: sideways speed (px/ms) that shifts to the wall
}

export const DEFAULT_SETTINGS: Settings = {
  handling: { ...DEFAULT_HANDLING },
  keys: {
    moveLeft: ["ArrowLeft"],
    moveRight: ["ArrowRight"],
    softDrop: ["ArrowDown"],
    hardDrop: ["Space"],
    rotateCW: ["ArrowUp", "KeyX"],
    rotateCCW: ["KeyZ"],
    rotate180: ["KeyA"],
    hold: ["KeyC", "ShiftLeft"],
    retry: ["KeyN"],
    hint: ["KeyH"],
  },
  volume: 0.7,
  bg: "cycle",
  bgIntensity: 0.85,
  particles: 1,
  boardBump: true,
  ghost: 0.5,
  grid: 0.5,
  countdown: true,
  allowUndo: true,
  actionText: true,
  actionTextSide: "left",
  username: "player",
  coachAutoHint: 3,
  coachGhost: false,
  coachKeys: true,
  finesseMode: false,
  burstMode: false,
  coachPace: 0,
  touchSens: 1.15,
  touchFlick: 1.1,
  touchWallFlick: 1.6,
};

const KEY = "ttrtrain.settings.v1";

export function loadSettings(): Settings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const p = JSON.parse(raw);
    if (p.bg && p.bg !== "cycle" && p.bg !== "off" && !BG_THEMES.some((t) => t.id === p.bg)) p.bg = "cycle";
    // new game used to be on R; move saved default bindings to N
    const saved = p.keys as Partial<Settings["keys"]> | undefined;
    const retry = saved?.retry?.join();
    const nTaken = Object.entries(saved ?? {}).some(([a, c]) => a !== "retry" && c.includes("KeyN"));
    if (saved && !nTaken && (retry === "KeyR" || retry === "KeyN,KeyR")) saved.retry = ["KeyN"];
    return {
      ...DEFAULT_SETTINGS,
      ...p,
      handling: { ...DEFAULT_SETTINGS.handling, ...(p.handling ?? {}) },
      keys: { ...DEFAULT_SETTINGS.keys, ...(p.keys ?? {}) },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {}
}

export const KEY_LABELS: Record<GameKey | "retry" | "hint", string> = {
  moveLeft: "Move left",
  moveRight: "Move right",
  softDrop: "Soft drop",
  hardDrop: "Hard drop",
  rotateCW: "Rotate clockwise",
  rotateCCW: "Rotate counter-clockwise",
  rotate180: "Rotate 180°",
  hold: "Hold",
  retry: "New game",
  hint: "Coach hint",
};

export function prettyCode(code: string): string {
  const map: Record<string, string> = {
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    ArrowDown: "↓",
    Space: "Space",
    ShiftLeft: "L-Shift",
    ShiftRight: "R-Shift",
    ControlLeft: "L-Ctrl",
    ControlRight: "R-Ctrl",
    AltLeft: "L-Alt",
    AltRight: "R-Alt",
    MetaLeft: "L-Cmd",
    MetaRight: "R-Cmd",
    Enter: "Enter",
    Backspace: "Bksp",
    Tab: "Tab",
    CapsLock: "Caps",
    Escape: "Esc",
  };
  if (map[code]) return map[code];
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return "Num " + code.slice(6);
  return code;
}

// Personal bests
export interface PB {
  value: number; // ms for 40l, score for blitz
  date: string;
}
const PB_KEY = "ttrtrain.pb.v1";
export function loadPBs(): Record<string, PB> {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(PB_KEY) ?? "{}");
  } catch {
    return {};
  }
}
export function submitPB(mode: string, value: number, lowerIsBetter: boolean): boolean {
  const pbs = loadPBs();
  const cur = pbs[mode];
  const better = !cur || (lowerIsBetter ? value < cur.value : value > cur.value);
  if (better) {
    pbs[mode] = { value, date: new Date().toISOString() };
    try {
      localStorage.setItem(PB_KEY, JSON.stringify(pbs));
    } catch {}
  }
  return better;
}

/** Pieces in a typical 40-line run, used to turn a pace into an expected time. */
export const PIECES_40L = 101;

/** "2:40" for the time `pieces` take at `pps` pieces per second. */
export function paceTime(pps: number, pieces = PIECES_40L): string {
  const sec = Math.round(pieces / pps);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}
