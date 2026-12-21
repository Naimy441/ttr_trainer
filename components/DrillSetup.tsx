"use client";

import { useEffect, useMemo, useState } from "react";
import { analyze, parseTTR } from "@/lib/engine/replay";
import { LoadedReplay } from "@/lib/game/session";
import { DrillRun, Situation, WELLS, findSituations, wellLabel } from "@/lib/drill/drill";
import { StoredItem, readReplay } from "@/lib/storage";

const PREFS_KEY = "ttrtrain.drill";
const LENGTHS = [3, 5, 8];
/** 6-3: six columns left of the well, three right of it */
const DEFAULT_WELL = 6;

function loadPrefs(): { well: number; len: number } {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return { well: WELLS.includes(p.well) ? p.well : DEFAULT_WELL, len: LENGTHS.includes(p.len) ? p.len : 5 };
  } catch {
    return { well: DEFAULT_WELL, len: 5 };
  }
}

/** Little 10-column strip with the well column cut out. */
function WellDiagram({ well }: { well: number }) {
  return (
    <div className="flex gap-[2px]">
      {WELLS.map((x) => (
        <span key={x} className={`h-4 w-[7px] rounded-[1px] ${x === well ? "bg-transparent outline outline-1 outline-white/25" : "bg-white/55"}`} />
      ))}
    </div>
  );
}

export default function DrillSetup({
  items,
  cache,
  onStart,
  onBack,
  onImport,
}: {
  /** the Replays (library) list: the pro games to cut situations from */
  items: StoredItem[];
  /** analysed replays, kept between visits (key: id + mtime) */
  cache: Map<string, LoadedReplay | null>;
  onStart: (run: DrillRun) => void;
  onBack: () => void;
  onImport: () => void;
}) {
  const [games, setGames] = useState<LoadedReplay[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [prefs, setPrefs] = useState(loadPrefs);

  // read + simulate every library replay (cached), yielding between files so the page stays responsive
  useEffect(() => {
    let alive = true;
    void (async () => {
      const out: LoadedReplay[] = [];
      setProgress({ done: 0, total: items.length });
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const key = `${it.id}|${it.mtime}`;
        if (!cache.has(key)) {
          await new Promise((r) => setTimeout(r, 0));
          if (!alive) return;
          try {
            const rep = parseTTR(await readReplay("library", it.id), it.id);
            cache.set(key, { ref: { kind: "library", id: it.id, name: it.name }, rep, analysis: analyze(rep) });
          } catch {
            cache.set(key, null);
          }
        }
        const lr = cache.get(key);
        if (lr) out.push(lr);
        if (alive) setProgress({ done: i + 1, total: items.length });
      }
      if (!alive) return;
      setGames(out);
      setProgress(null);
    })();
    return () => {
      alive = false;
    };
  }, [items, cache]);

  const byWell = useMemo(() => {
    const m = new Map<number, Situation[]>();
    for (const g of games) for (const s of findSituations(g, prefs.len)) m.set(s.well, [...(m.get(s.well) ?? []), s]);
    return m;
  }, [games, prefs.len]);

  const pool = useMemo(() => byWell.get(prefs.well) ?? [], [byWell, prefs.well]);
  const players = useMemo(() => [...new Set(pool.map((s) => s.src.rep.meta.username))], [pool]);

  const setPref = (p: Partial<typeof prefs>) => {
    const n = { ...prefs, ...p };
    setPrefs(n);
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(n));
    } catch {}
  };

  const start = () => {
    if (pool.length) onStart(new DrillRun(pool, prefs.well, prefs.len));
  };

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.code === "Escape") onBack();
      else if (e.code === "Enter" && !e.repeat) start();
      else if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
        const d = e.code === "ArrowRight" ? 1 : -1;
        setPref({ well: Math.max(0, Math.min(WELLS.length - 1, prefs.well + d)) });
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  return (
    <div className="anim-in mt-8 flex max-w-[760px] flex-col gap-6">
      <div>
        <button className="btn btn-sm -ml-0.5 gap-1.5 pl-1.5" onClick={onBack} title="Back (Esc)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 18l-6-6 6-6" />
          </svg>
          Back
          <span className="kbd ml-1">Esc</span>
        </button>
        <h1 className="mt-4 font-display text-4xl font-bold">Pattern drills</h1>
        <p className="mt-2 max-w-[560px] text-sm text-dim">
          Short situations cut from the pro games in your Replays. You get the pro&apos;s board, hold and queue; place the next pieces where
          they did. A miss rewinds the piece. Situations you miss come back a few boards later.
        </p>
      </div>

      {items.length === 0 ? (
        <div className="panel flex flex-col items-center gap-3 p-10 text-center text-sm text-dim">
          <div>Import some pro .ttr replays first. Drills are cut from them.</div>
          <button className="btn" onClick={onImport}>
            Import .ttr
          </button>
        </div>
      ) : progress ? (
        <div className="panel p-6 text-sm text-dim">
          Reading replays <span className="num text-ink">{progress.done}</span>/<span className="num">{progress.total}</span>…
        </div>
      ) : (
        <>
          <div className="panel p-4">
            <div className="mb-3 flex items-baseline justify-between">
              <span className="label">Stacking style (well column)</span>
              <span className="text-xs text-dim">
                <span className="kbd">←</span> <span className="kbd">→</span>
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {WELLS.map((w) => {
                const n = byWell.get(w)?.length ?? 0;
                const on = prefs.well === w;
                return (
                  <button
                    key={w}
                    className={`flex flex-col items-start gap-2 rounded-md border px-3 py-2.5 text-left transition-colors ${
                      on ? "border-ink bg-white/[0.08]" : "border-line hover:bg-white/[0.04]"
                    } ${n ? "" : "opacity-40"}`}
                    onClick={() => setPref({ well: w })}
                  >
                    <WellDiagram well={w} />
                    <div className="flex w-full items-baseline justify-between">
                      <span className="font-display text-lg font-semibold">{wellLabel(w)}</span>
                      <span className="num text-[11px] text-dim">{n}</span>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="mt-3 text-[11px] text-dim">
              The number is how many situations your replays have in that style. A situation is kept only when the pro held that
              well for every piece of it and made no new holes.
            </div>
          </div>

          <div className="panel flex flex-wrap items-center justify-between gap-3 p-4">
            <span className="label">Pieces per situation</span>
            <div className="flex gap-1.5">
              {LENGTHS.map((l) => (
                <button key={l} className={`btn btn-sm num ${prefs.len === l ? "btn-primary" : ""}`} onClick={() => setPref({ len: l })}>
                  {l}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button className="btn btn-primary" disabled={!pool.length} onClick={start}>
              Start {wellLabel(prefs.well)} drills <span className="kbd !border-black/25 !text-black/60">Enter</span>
            </button>
            <span className="text-xs text-dim">
              {pool.length
                ? `${pool.length} situations from ${players.length} player${players.length === 1 ? "" : "s"}: ${players.slice(0, 6).join(", ")}${players.length > 6 ? "…" : ""}`
                : "No situations in this style. Import replays of players who stack this way, or pick another style."}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
