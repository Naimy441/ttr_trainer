"use client";

import { PIECE_COLORS, PieceType, SHAPES } from "@/lib/engine/pieces";
import { sfx } from "@/lib/audio/sfx";
import type { ReactNode } from "react";

export function MiniPiece({ type, size = 12, gray = false }: { type: PieceType; size?: number; gray?: boolean }) {
  const cells = SHAPES[type][0];
  const xs = cells.map((c) => c[0]);
  const ys = cells.map((c) => c[1]);
  const minX = Math.min(...xs),
    minY = Math.min(...ys);
  const w = Math.max(...xs) - minX + 1,
    h = Math.max(...ys) - minY + 1;
  const col = gray ? PIECE_COLORS.g : PIECE_COLORS[type];
  return (
    <svg width={w * size} height={h * size} viewBox={`0 0 ${w} ${h}`} className="inline-block shrink-0">
      {cells.map(([x, y], i) => (
        <rect key={i} x={x - minX + 0.06} y={y - minY + 0.06} width={0.88} height={0.88} rx={0.14} fill={col} />
      ))}
    </svg>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  hint?: string;
}) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <label className="block py-2">
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-sm font-medium text-ink">{label}</span>
        <span className="num text-sm text-ink">{format ? format(value) : value}</span>
      </div>
      <input
        type="range"
        className="slider"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ["--fill" as string]: `${fill}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <div className="mt-1.5 text-xs text-dim">{hint}</div>}
    </label>
  );
}

export function Toggle({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <button
      type="button"
      onClick={() => {
        sfx.uiClick();
        onChange(!value);
      }}
      className="flex w-full items-center justify-between gap-4 rounded-lg py-2.5 text-left"
    >
      <span>
        <span className="block text-sm font-medium text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-dim">{hint}</span>}
      </span>
      <span
        className={`relative h-[18px] w-8 shrink-0 rounded-[3px] border transition-colors ${value ? "border-ink bg-ink" : "border-white/20 bg-transparent"}`}
      >
        <span
          className={`absolute top-[2px] h-3 w-3 rounded-[2px] transition-all duration-150 ${value ? "left-[15px] bg-[#0b0c10]" : "left-[2px] bg-white/50"}`}
        />
      </span>
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex flex-wrap border border-line">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => {
            sfx.uiClick();
            onChange(o.value);
          }}
          className={`px-3 py-1.5 text-xs font-medium transition-colors ${
            value === o.value ? "bg-ink text-[#0b0c10]" : "text-dim hover:text-ink"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ModeBadge({ mode }: { mode: string }) {
  const label = mode === "40l" ? "40L" : mode.toUpperCase();
  return <span className="label !text-[10px] !text-ink">{label}</span>;
}

/** The TTRTrain mark: orange L + blue J forming a T (same as app/icon.svg). */
export function Logo({ size = 24 }: { size?: number }) {
  const cells: [number, number, string][] = [
    [0, 0, "#f59342"],
    [1, 0, "#f59342"],
    [1, 1, "#f59342"],
    [1, 2, "#f59342"],
    [2, 0, "#5b6cf0"],
    [3, 0, "#5b6cf0"],
    [2, 1, "#5b6cf0"],
    [2, 2, "#5b6cf0"],
  ];
  return (
    <svg width={size} height={(size * 47.5) / 64} viewBox="0 8.25 64 47.5" className="inline-block shrink-0" aria-hidden>
      {cells.map(([x, y, c], i) => (
        <rect key={i} x={x * 16.5} y={8.25 + y * 16.5} width={14.5} height={14.5} rx={2} fill={c} />
      ))}
    </svg>
  );
}

export function DownloadIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="M7 10l5 5 5-5" />
      <path d="M12 15V3" />
    </svg>
  );
}
