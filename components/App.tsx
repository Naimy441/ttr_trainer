"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Background from "./Background";
import GameScreen, { GameConfig } from "./GameScreen";
import SettingsModal from "./SettingsModal";
import DrillSetup from "./DrillSetup";
import { DownloadIcon, Logo, MiniPiece } from "./ui";
import { sfx } from "@/lib/audio/sfx";
import { ModeId } from "@/lib/engine/engine";
import { analyze, parseTTR } from "@/lib/engine/replay";
import { LoadedReplay } from "@/lib/game/session";
import { hasSavedReview } from "@/lib/review/client";
import { LOCAL_FEATURES } from "@/lib/features";
import { BG_THEMES, BgTheme, DEFAULT_SETTINGS, PB, Settings, loadPBs, loadSettings, saveSettings } from "@/lib/settings";
import { StoreKind, StoredItem, deleteReplay, downloadText, fmtTime, listReplays, readReplay, saveReplay } from "@/lib/storage";

type Screen = { s: "home" } | { s: "detail"; rep: LoadedReplay } | { s: "drills" } | { s: "game"; config: GameConfig };

interface Toast {
  id: number;
  text: string;
  tone: "info" | "ok" | "err";
}

const CYCLE_KEY = "ttrtrain.bgcycle";

const fmtDate = (d: Date) =>
  `${d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;


export default function App() {
  const [settings, setSettingsState] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [screen, setScreen] = useState<Screen>({ s: "home" });
  const [showSettings, setShowSettings] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dragging, setDragging] = useState(false);
  const [tab, setTab] = useState<StoreKind>("library");
  const [lists, setLists] = useState<Record<StoreKind, StoredItem[]>>({ library: [], game: [] });
  const [pbs, setPbs] = useState<Record<string, PB>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [sel, setSel] = useState(-1);
  const [cycle, setCycle] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  // analysed library replays for drills, kept while the app is open
  const [drillCache] = useState(() => new Map<string, LoadedReplay | null>());
  // true while the highlighted row came from mouse hover (cleared when the mouse leaves the list)
  const selByMouse = useRef(false);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setSettingsState(loadSettings());
    setPbs(loadPBs());
    setCycle(Number(localStorage.getItem(CYCLE_KEY) ?? 0) || 0);
    setLoaded(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const bg: BgTheme = settings.bg === "cycle" ? BG_THEMES[cycle % BG_THEMES.length].id : settings.bg;

  const nextBackground = useCallback(() => {
    setCycle((c) => {
      const n = c + 1;
      try {
        localStorage.setItem(CYCLE_KEY, String(n % BG_THEMES.length));
      } catch {}
      return n;
    });
  }, []);

  const setSettings = useCallback((s: Settings) => {
    setSettingsState(s);
    saveSettings(s);
    sfx.setVolume(s.volume);
  }, []);

  /** Manual "next background": advances the cycle, or steps a fixed choice to the next theme. */
  const cycleBackground = useCallback(() => {
    if (settings.bg === "cycle") {
      nextBackground();
      return;
    }
    const i = BG_THEMES.findIndex((t) => t.id === settings.bg);
    setSettings({ ...settings, bg: BG_THEMES[(i + 1) % BG_THEMES.length].id });
  }, [settings, nextBackground, setSettings]);

  useEffect(() => {
    sfx.setVolume(settings.volume);
  }, [settings.volume]);

  const toast = useCallback((text: string, tone: Toast["tone"] = "info") => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200);
  }, []);

  const refresh = useCallback(async (kind?: StoreKind) => {
    for (const k of kind ? [kind] : (["library", "game"] as StoreKind[])) {
      try {
        const r = await listReplays(k);
        setLists((l) => ({ ...l, [k]: r.items }));
      } catch {}
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (screen.s === "home") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPbs(loadPBs());
      void refresh(); // picks up reviews generated while away
    }
  }, [screen, refresh]);

  useEffect(() => {
    const u = () => sfx.ensure();
    window.addEventListener("pointerdown", u);
    window.addEventListener("keydown", u);
    return () => {
      window.removeEventListener("pointerdown", u);
      window.removeEventListener("keydown", u);
    };
  }, []);

  const openStored = useCallback(
    async (kind: StoreKind, item: { id: string; name: string }): Promise<LoadedReplay | null> => {
      setBusy(item.id);
      try {
        const text = await readReplay(kind, item.id);
        const rep = parseTTR(text, item.id);
        const analysis = analyze(rep);
        for (const w of rep.warnings) toast(w);
        return { ref: { kind, id: item.id, name: item.name }, rep, analysis };
      } catch (e) {
        toast((e as Error).message, "err");
        return null;
      } finally {
        setBusy(null);
      }
    },
    [toast]
  );

  const importFiles = useCallback(
    async (files: FileList | File[]) => {
      let first: LoadedReplay | null = null;
      for (const f of Array.from(files)) {
        try {
          const text = await f.text();
          const rep = parseTTR(text, f.name);
          const analysis = analyze(rep);
          const saved = await saveReplay("library", `${rep.meta.username} ${rep.meta.gamemode} ${f.name.replace(/\.ttr$/i, "")}`, text);
          const lr: LoadedReplay = { ref: { kind: "library", id: saved.id, name: saved.id.replace(/\.ttr$/, "") }, rep, analysis };
          if (!first) first = lr;
          toast(`Imported ${rep.meta.username} · ${rep.meta.gamemode.toUpperCase()}`, "ok");
          for (const w of rep.warnings) toast(w);
        } catch (e) {
          toast(`${f.name}: ${(e as Error).message}`, "err");
        }
      }
      void refresh("library");
      setTab("library");
      if (first) setScreen({ s: "detail", rep: first });
    },
    [refresh, toast]
  );

  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (e.dataTransfer?.files?.length) void importFiles(e.dataTransfer.files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [importFiles]);

  const onSaveGame = useCallback(
    async (text: string, name: string) => {
      try {
        const r = await saveReplay("game", name, text);
        void refresh("game");
        return r;
      } catch {
        toast("Couldn't save replay", "err");
        return null;
      }
    },
    [refresh, toast]
  );

  const play = useCallback((config: GameConfig) => {
    sfx.ensure();
    setScreen({ s: "game", config });
  }, []);

  const exitGame = useCallback(() => {
    setScreen((s) => {
      if (s.s !== "game") return { s: "home" };
      if (s.config.kind === "drill") return { s: "drills" };
      return s.config.source ? { s: "detail", rep: s.config.source } : { s: "home" };
    });
  }, []);

  const onWatchSaved = useCallback(
    async (id: string) => {
      const lr = await openStored("game", { id, name: id.replace(/\.ttr$/, "") });
      if (lr) setScreen({ s: "game", config: { kind: "watch", source: lr } });
    },
    [openStored]
  );

  const onReviewSaved = useCallback(
    async (id: string) => {
      const lr = await openStored("game", { id, name: id.replace(/\.ttr$/, "") });
      if (lr) setScreen({ s: "game", config: { kind: "watch", source: lr, review: true } });
    },
    [openStored]
  );

  useEffect(() => {
    if (screen.s === "game" || showSettings) return;
    const h = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (screen.s === "home") {
        const items = lists[tab];
        if (e.code === "ArrowUp" || e.code === "KeyW" || e.code === "ArrowDown" || e.code === "KeyS") {
          e.preventDefault();
          const d = e.code === "ArrowUp" || e.code === "KeyW" ? -1 : 1;
          selByMouse.current = false;
          if (items.length) setSel((v) => (v < 0 ? (d > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, v + d))));
          return;
        }
        if (e.code === "Enter" && sel >= 0 && items[sel]) {
          const it = items[sel];
          void openStored(tab, it).then((lr) => lr && setScreen({ s: "detail", rep: lr }));
          return;
        }
        if (e.code === "Digit1" || e.code === "Enter") play({ kind: "play", mode: "40l" });
        else if (e.code === "Digit2") play({ kind: "play", mode: "blitz" });
        else if (e.code === "Digit3") play({ kind: "play", mode: "zen" });
        else if (e.code === "Digit4") setScreen({ s: "drills" });
        else if (e.code === "ArrowLeft" || e.code === "KeyA") {
          if (tab !== "library") setSel(-1);
          setTab("library");
        } else if (e.code === "ArrowRight" || e.code === "KeyD") {
          if (tab !== "game") setSel(-1);
          setTab("game");
        }
      } else if (screen.s === "detail") {
        if (e.code === "Escape") setScreen({ s: "home" });
        else if (e.code === "KeyC" || e.code === "Enter") play({ kind: "coach", source: screen.rep, startPiece: 0 });
        else if (e.code === "KeyW") play({ kind: "watch", source: screen.rep });
        else if (e.code === "KeyR" && LOCAL_FEATURES) play({ kind: "watch", source: screen.rep, review: true });
        else if (e.code === "KeyP") play({ kind: "play", mode: screen.rep.rep.mode, source: screen.rep });
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [screen, showSettings, play, lists, tab, sel, openStored]);

  if (!loaded) return <div className="fixed inset-0 bg-[#07080b]" />;

  return (
    <div className={`fixed inset-0 ${dragging ? "dropzone-active" : ""}`}>
      <Background theme={bg} intensity={settings.bgIntensity} />

      {screen.s === "game" ? (
        <GameScreen
          key={JSON.stringify([screen.config.kind, screen.config.kind === "coach" ? screen.config.startPiece : 0])}
          config={screen.config}
          settings={settings}
          setSettings={setSettings}
          onExit={exitGame}
          onNavigate={(c) => setScreen({ s: "game", config: c })}
          onSaveGame={onSaveGame}
          onWatchSaved={onWatchSaved}
          onReviewSaved={onReviewSaved}
          onGameStart={nextBackground}
          onCycleBackground={cycleBackground}
          onOpenSettings={() => setShowSettings(true)}
          bgLabel={BG_THEMES.find((t) => t.id === bg)?.label ?? "Off"}
        />
      ) : (
        <div className="absolute inset-0 overflow-y-auto bg-black/45 scroll-thin">
          <div className="mx-auto flex min-h-full max-w-[1100px] flex-col px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-8 sm:py-8">
            <header className="flex items-center justify-between">
              <button className="flex items-center gap-3 font-display text-2xl font-bold tracking-[0.12em]" onClick={() => setScreen({ s: "home" })}>
                <Logo size={34} />
                <span>
                  TTR<span className="text-dim">TRAIN</span>
                </span>
              </button>
              <div className="flex items-center gap-2">
                <button className="btn" onClick={() => fileRef.current?.click()}>
                  Import .ttr
                </button>
                <button className="btn" onClick={() => setShowSettings(true)}>
                  Settings
                </button>
              </div>
            </header>
            <input
              ref={fileRef}
              type="file"
              accept=".ttr,application/json"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void importFiles(e.target.files);
                e.target.value = "";
              }}
            />

            {screen.s === "home" && (
              <Home
                pbs={pbs}
                onPlay={(m) => play({ kind: "play", mode: m })}
                onDrills={() => setScreen({ s: "drills" })}
                tab={tab}
                setTab={setTab}
                lists={lists}
                busy={busy}
                sel={sel}
                setSel={(n) => {
                  selByMouse.current = true;
                  setSel(n);
                }}
                onListLeave={() => {
                  if (selByMouse.current) setSel(-1);
                }}
                onOpen={async (kind, it) => {
                  const lr = await openStored(kind, it);
                  if (lr) setScreen({ s: "detail", rep: lr });
                }}
                onQuick={async (kind, it, what) => {
                  const lr = await openStored(kind, it);
                  if (!lr) return;
                  if (what === "coach") play({ kind: "coach", source: lr, startPiece: 0 });
                  else play({ kind: "watch", source: lr, review: what === "review" });
                }}
                onDelete={async (kind, it) => {
                  await deleteReplay(kind, it.id);
                  void refresh(kind);
                }}
                onDownload={async (kind, it) => downloadText(it.id, await readReplay(kind, it.id))}
                onImport={() => fileRef.current?.click()}
              />
            )}
            {screen.s === "drills" && (
              <DrillSetup
                items={lists.library}
                cache={drillCache}
                onBack={() => setScreen({ s: "home" })}
                onImport={() => fileRef.current?.click()}
                onStart={(run) => play({ kind: "drill", run })}
              />
            )}
            {screen.s === "detail" && (
              <Detail
                lr={screen.rep}
                onBack={() => setScreen({ s: "home" })}
                onCoach={(k) => play({ kind: "coach", source: screen.rep, startPiece: k })}
                onWatch={(k) => play({ kind: "watch", source: screen.rep, startPiece: k })}
                onReview={() => play({ kind: "watch", source: screen.rep, review: true })}
                onPlay={() => play({ kind: "play", mode: screen.rep.rep.mode, source: screen.rep })}
                onDownload={async () => downloadText(screen.rep.ref.id, await readReplay(screen.rep.ref.kind, screen.rep.ref.id))}
              />
            )}
          </div>
        </div>
      )}

      {showSettings && <SettingsModal settings={settings} setSettings={setSettings} onClose={() => setShowSettings(false)} />}

      <div className="pointer-events-none fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-1.5">
        {toasts.map((t) => (
          <div key={t.id} className={`panel anim-in px-3.5 py-2 text-[13px] ${t.tone === "err" ? "text-rose-300" : "text-ink"}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

const MODES: { id: ModeId; title: string; key: string }[] = [
  { id: "40l", title: "40 Lines", key: "1" },
  { id: "blitz", title: "Blitz", key: "2" },
  { id: "zen", title: "Zen", key: "3" },
];

function Home(props: {
  pbs: Record<string, PB>;
  onPlay: (m: ModeId) => void;
  onDrills: () => void;
  tab: StoreKind;
  setTab: (t: StoreKind) => void;
  lists: Record<StoreKind, StoredItem[]>;
  busy: string | null;
  sel: number;
  setSel: (n: number) => void;
  onListLeave: () => void;
  onOpen: (k: StoreKind, it: StoredItem) => void;
  onQuick: (k: StoreKind, it: StoredItem, what: "coach" | "watch" | "review") => void;
  onDelete: (k: StoreKind, it: StoredItem) => void;
  onDownload: (k: StoreKind, it: StoredItem) => void;
  onImport: () => void;
}) {
  const { pbs, tab, lists } = props;
  const items = lists[tab];
  return (
    <div className="anim-in mt-10 grid flex-1 grid-cols-1 gap-8 md:grid-cols-[280px_minmax(0,1fr)]">
      <section>
        <div className="label mb-3">Play</div>
        <div className="panel divide-y divide-line">
          {MODES.map((m) => {
            const pb = pbs[m.id];
            const pbText = pb ? (m.id === "40l" ? fmtTime(pb.value) : m.id === "blitz" ? pb.value.toLocaleString() : "") : "";
            return (
              <button
                key={m.id}
                onClick={() => props.onPlay(m.id)}
                className="group flex w-full items-center justify-between px-4 py-4 text-left transition-colors hover:bg-white/[0.06]"
              >
                <div>
                  <div className="font-display text-xl font-semibold uppercase tracking-wider">{m.title}</div>
                  <div className="num mt-0.5 h-4 text-xs text-dim">{pbText && `PB ${pbText}`}</div>
                </div>
                <span className="kbd opacity-50 group-hover:opacity-100">{m.key}</span>
              </button>
            );
          })}
        </div>
        <div className="label mb-3 mt-6">Train</div>
        <div className="panel">
          <button onClick={props.onDrills} className="group flex w-full items-center justify-between px-4 py-4 text-left transition-colors hover:bg-white/[0.06]">
            <div>
              <div className="font-display text-xl font-semibold uppercase tracking-wider">Pattern drills</div>
              <div className="mt-0.5 text-xs text-dim">Play the pro&apos;s next pieces</div>
            </div>
            <span className="kbd opacity-50 group-hover:opacity-100">4</span>
          </button>
        </div>
      </section>

      <section className="flex min-h-0 flex-col">
        <div className="mb-3 flex items-center gap-5">
          {(["library", "game"] as StoreKind[]).map((t) => (
            <button key={t} onClick={() => props.setTab(t)} className={`label transition-colors ${tab === t ? "!text-ink" : "hover:!text-ink"}`}>
              {t === "library" ? "Replays" : "My games"} <span className="num ml-1 opacity-60">{lists[t].length}</span>
            </button>
          ))}
        </div>
        <div className="panel overflow-hidden">
          {items.length === 0 ? (
            <div className="flex h-full min-h-[300px] flex-col items-center justify-center gap-3 p-10 text-center text-sm text-dim">
              {tab === "library" ? (
                <>
                  <div>Drop .ttr replays anywhere to import them.</div>
                  <button className="btn" onClick={props.onImport}>
                    Import .ttr
                  </button>
                </>
              ) : (
                <div>Games you play are saved here automatically.</div>
              )}
            </div>
          ) : (
            <div className="scroll-thin max-h-[calc(100vh-200px)] divide-y divide-line overflow-y-auto" onMouseLeave={props.onListLeave}>
              {items.map((it, i) => (
                <ReplayRow
                  key={it.id}
                  it={it}
                  kind={tab}
                  selected={props.sel === i}
                  onHover={() => props.setSel(i)}
                  busy={props.busy === it.id}
                  onOpen={props.onOpen}
                  onQuick={props.onQuick}
                  onDelete={props.onDelete}
                  onDownload={props.onDownload}
                />
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function ReplayRow({
  it,
  kind,
  selected,
  onHover,
  busy,
  onOpen,
  onQuick,
  onDelete,
  onDownload,
}: {
  it: StoredItem;
  kind: StoreKind;
  selected: boolean;
  onHover: () => void;
  busy: boolean;
  onOpen: (k: StoreKind, it: StoredItem) => void;
  onQuick: (k: StoreKind, it: StoredItem, what: "coach" | "watch" | "review") => void;
  onDelete: (k: StoreKind, it: StoredItem) => void;
  onDownload: (k: StoreKind, it: StoredItem) => void;
}) {
  const m = it.meta;
  const [confirm, setConfirm] = useState(false);
  const mode = m?.gamemode ?? "?";
  const main = mode === "blitz" ? `${(m?.score ?? 0).toLocaleString()}` : m?.reason === "clear" ? fmtTime(m?.finalTimeMs) : `${m?.lines ?? 0} lines`;
  const title =
    kind === "library"
      ? m?.username ?? it.name
      : ({ coach: "Coach", seed: "Seed run", play: "Play" } as Record<string, string>)[it.name.split("_")[1]] ?? it.name;
  const date = m?.date ? new Date(m.date) : null;
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <div
      ref={rowRef}
      className={`flex cursor-pointer items-center gap-4 border-l-2 px-4 py-3 transition-colors ${
        selected ? "border-l-ink bg-white/[0.07]" : "border-l-transparent"
      } ${busy ? "opacity-50" : ""}`}
      onClick={() => onOpen(kind, it)}
      onMouseEnter={selected ? undefined : onHover}
    >
      <span className="label w-10 shrink-0 !text-[10px]">{mode === "40l" ? "40L" : mode}</span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <span className="truncate">
            {title}
            {m?.source && <span className="ml-2 text-dim">vs {m.source.split(" · ")[0]}</span>}
          </span>
          {it.reviewed && (
            // right padding is 1px less than the left to cancel the trailing letter-spacing
            <span className="shrink-0 rounded-[3px] border border-line bg-white/[0.05] pb-[2px] pl-[6px] pr-[5px] pt-[3px] font-display text-[9px] font-bold uppercase leading-none tracking-[0.12em] text-dim">
              Reviewed
            </span>
          )}
        </div>
        <div className="truncate text-xs text-dim">{date ? fmtDate(date) : ""}</div>
      </div>
      <div
        className={`flex items-center gap-1 transition-opacity ${selected ? "opacity-100" : "pointer-events-none opacity-0"}`}
        onClick={(e) => e.stopPropagation()}
      >
        <button className="btn btn-sm" onClick={() => onQuick(kind, it, "coach")}>
          Coach
        </button>
        <button className="btn btn-sm" onClick={() => onQuick(kind, it, "watch")}>
          Watch
        </button>
        {LOCAL_FEATURES && (
          <button className="btn btn-sm" title="Review with Claude" onClick={() => onQuick(kind, it, "review")}>
            Review
          </button>
        )}
        <button className="btn btn-sm btn-ghost" title="Download" onClick={() => onDownload(kind, it)}>
          <DownloadIcon />
        </button>
        <button
          className="btn btn-sm btn-ghost btn-danger"
          title="Delete"
          onClick={() => (confirm ? onDelete(kind, it) : setConfirm(true))}
          onMouseLeave={() => setConfirm(false)}
        >
          {confirm ? "Delete?" : <span className="text-lg leading-none">×</span>}
        </button>
      </div>
      <div className="w-28 text-right">
        <div className="num text-sm">{main}</div>
        <div className="num text-[11px] text-dim">{m?.pps ? `${m.pps.toFixed(2)} pps` : ""}</div>
      </div>
    </div>
  );
}

function Detail({
  lr,
  onBack,
  onCoach,
  onWatch,
  onPlay,
  onDownload,
  onReview,
}: {
  lr: LoadedReplay;
  onBack: () => void;
  onCoach: (k: number) => void;
  onWatch: (k: number) => void;
  onReview: () => void;
  onPlay: () => void;
  onDownload: () => void;
}) {
  const { rep, analysis } = lr;
  const m = rep.meta;
  const st = analysis.engine.s.stats;
  const pl = analysis.placements;
  const timeMs = (analysis.endTime * 1000) / 60;
  const [start, setStart] = useState(0);
  const [hasReview, setHasReview] = useState(false);
  useEffect(() => {
    if (!LOCAL_FEATURES) return;
    let alive = true;
    void hasSavedReview(lr.ref.kind, lr.ref.id).then((v) => alive && setHasReview(v));
    return () => {
      alive = false;
    };
  }, [lr.ref.kind, lr.ref.id]);

  const roll = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < pl.length; i++) {
      const j = Math.max(0, i - 9);
      const dt = (pl[i].lockTime - (j ? pl[j - 1].lockTime : 0)) / 60;
      out.push((i - j + 1) / Math.max(0.05, dt));
    }
    return out;
  }, [pl]);
  const maxRoll = Math.max(1, ...roll);
  const W = 600,
    H = 80;
  const path = roll.map((v, i) => `${i === 0 ? "M" : "L"}${(i / Math.max(1, roll.length - 1)) * W},${H - (v / maxRoll) * (H - 6)}`).join(" ");
  const sx = (start / Math.max(1, pl.length - 1)) * W;

  const stats: [string, string][] = [
    [rep.mode === "blitz" ? "Score" : "Time", rep.mode === "blitz" ? st.score.toLocaleString() : fmtTime(m.finalTimeMs ?? timeMs)],
    ["PPS", (st.pieces / Math.max(0.01, timeMs / 1000)).toFixed(2)],
    ["KPP", (st.inputs / Math.max(1, st.pieces)).toFixed(2)],
    ["Finesse", `${((st.perfectPieces / Math.max(1, st.pieces)) * 100).toFixed(1)}%`],
    ["Pieces", String(st.pieces)],
    ["Holds", String(st.holds)],
  ];

  return (
    <div className="anim-in mt-8 flex flex-col gap-6">
      <div>
        <button className="btn btn-sm -ml-0.5 gap-1.5 pl-1.5" onClick={onBack} title="Back (Esc)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 18l-6-6 6-6" />
          </svg>
          Back
          <span className="kbd ml-1">Esc</span>
        </button>
        <div className="mt-4 flex items-baseline gap-3">
          <h1 className="font-display text-4xl font-bold">{m.username}</h1>
          <span className="label">{rep.mode === "40l" ? "40L" : rep.mode}</span>
          <span className="text-sm text-dim">
            {m.date ? fmtDate(new Date(m.date)) : ""}
          </span>
        </div>
      </div>

      <div className="panel grid grid-cols-3 sm:grid-cols-6 sm:divide-x sm:divide-line">
        {stats.map(([l, v]) => (
          <div key={l} className="px-4 py-3">
            <div className="label !text-[10px]">{l}</div>
            <div className="num mt-1 text-xl">{v}</div>
          </div>
        ))}
      </div>

      <div className="panel p-4">
        <div className="mb-3 flex items-baseline justify-between">
          <span className="label">Start from piece</span>
          <span className="num text-sm">
            {start + 1} <span className="text-dim">/ {pl.length}</span>
          </span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-20 w-full" preserveAspectRatio="none">
          {path && <path d={`${path} L${W},${H} L0,${H} Z`} fill="rgba(255,255,255,0.06)" />}
          {path && <path d={path} fill="none" stroke="rgba(236,238,243,0.7)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
          <line x1={sx} x2={sx} y1={0} y2={H} stroke="#ffd34d" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
        <input
          type="range"
          className="slider mt-3"
          min={0}
          max={Math.max(0, pl.length - 1)}
          value={start}
          style={{ ["--fill" as string]: `${(start / Math.max(1, pl.length - 1)) * 100}%` }}
          onChange={(e) => setStart(Number(e.target.value))}
        />
        <div className="mt-3 flex items-center gap-2 overflow-hidden">
          {pl.slice(start, start + 16).map((p, i) => (
            <span key={i} className={i === 0 ? "" : "opacity-50"}>
              <MiniPiece type={p.type} size={7} />
            </span>
          ))}
        </div>
        <div className="mt-2 text-[11px] text-dim">Line shows pace: pieces per second, averaged over 10 pieces.</div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" onClick={() => onCoach(start)}>
          Coach <span className="kbd !border-black/25 !text-black/60">C</span>
        </button>
        <button className="btn" onClick={() => onWatch(start)}>
          Watch <span className="kbd">W</span>
        </button>
        <button className="btn" onClick={onPlay}>
          Play same seed <span className="kbd">P</span>
        </button>
        {LOCAL_FEATURES && (
          <button className="btn" onClick={onReview}>
            {hasReview ? "Review" : "Review with Claude"} <span className="kbd">R</span>
          </button>
        )}
        <div className="flex-1" />
        <span className="num text-[11px] text-dim">
          seed {rep.opts.seed} · DAS {rep.opts.handling.das}, ARR {rep.opts.handling.arr}, SDF{" "}
          {rep.opts.handling.sdf >= 41 ? <svg
              width="13"
              height="7"
              viewBox="0 0 26 14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              className="inline-block align-middle"
              style={{ marginTop: -3 }}
              aria-label="infinite"
            >
              <path d="M13 7c-2.5-3.5-4.5-5-7-5a5 5 0 0 0 0 10c2.5 0 4.5-1.5 7-5s4.5-5 7-5a5 5 0 0 1 0 10c-2.5 0-4.5-1.5-7-5z" />
            </svg> : rep.opts.handling.sdf}
        </span>
        <button className="btn btn-sm btn-ghost" onClick={onDownload}>
          <DownloadIcon size={14} /> .ttr
        </button>
      </div>
    </div>
  );
}
