"use client";

import { useEffect, useState } from "react";
import { GameKey } from "@/lib/engine/engine";
import { sfx } from "@/lib/audio/sfx";
import { BG_THEMES, BgSetting, DEFAULT_SETTINGS, KEY_LABELS, Settings, prettyCode } from "@/lib/settings";
import { Segmented, Slider, Toggle } from "./ui";

type Tab = "handling" | "controls" | "visual" | "audio" | "coach";

export default function SettingsModal({
  settings,
  setSettings,
  onClose,
}: {
  settings: Settings;
  setSettings: (s: Settings) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("handling");
  const [binding, setBinding] = useState<keyof Settings["keys"] | null>(null);
  const h = settings.handling;
  const setH = (p: Partial<Settings["handling"]>) => setSettings({ ...settings, handling: { ...h, ...p } });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (binding) {
        e.preventDefault();
        e.stopPropagation();
        if (e.code === "Escape") {
          setBinding(null);
          return;
        }
        const keys = { ...settings.keys };
        // remove this code from any other action
        for (const k of Object.keys(keys) as (keyof Settings["keys"])[]) keys[k] = keys[k].filter((c) => c !== e.code);
        keys[binding] = [e.code, ...keys[binding].filter((c) => c !== e.code)].slice(0, 2);
        setSettings({ ...settings, keys });
        sfx.uiClick();
        setBinding(null);
        return;
      }
      if (e.code === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [binding, settings, setSettings, onClose]);

  const fr = (v: number) => `${v}f · ${Math.round((v * 1000) / 60)}ms`;

  return (
    <div className="anim-fade fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6" onMouseDown={onClose}>
      <div className="panel anim-in flex h-[min(640px,90vh)] w-[min(800px,96vw)] overflow-hidden !bg-[rgba(13,14,19,0.98)]" onMouseDown={(e) => e.stopPropagation()}>
        <nav className="flex w-44 shrink-0 flex-col gap-0.5 border-r border-line p-3">
          <div className="label mb-3 px-2">Settings</div>
          {(
            [
              ["handling", "Handling"],
              ["controls", "Controls"],
              ["visual", "Visuals"],
              ["audio", "Audio"],
              ["coach", "Coach & profile"],
            ] as [Tab, string][]
          ).map(([t, l]) => (
            <button
              key={t}
              onClick={() => {
                sfx.uiClick();
                setTab(t);
              }}
              className={`px-3 py-2 text-left text-sm transition-colors ${tab === t ? "bg-white/10 text-ink" : "text-dim hover:text-ink"}`}
            >
              {l}
            </button>
          ))}
          <div className="flex-1" />
          <button className="btn btn-sm btn-ghost text-dim" onClick={() => setSettings({ ...DEFAULT_SETTINGS, username: settings.username })}>
            Reset to defaults
          </button>
        </nav>
        <div className="scroll-thin flex-1 overflow-y-auto p-7">
          <div className="mb-5 flex items-center justify-between">
            <h2 className="font-display text-xl font-semibold capitalize">{tab === "coach" ? "Coach & profile" : tab}</h2>
            <button className="btn btn-sm btn-ghost" onClick={onClose}>
              Done <span className="kbd">Esc</span>
            </button>
          </div>

          {tab === "handling" && (
            <div className="divide-y divide-line">
              <Slider label="DAS — delayed auto shift" value={h.das} min={1} max={20} step={0.1} onChange={(v) => setH({ das: v })} format={fr} hint="How long you hold left/right before the piece starts sliding." />
              <Slider label="ARR — auto repeat rate" value={h.arr} min={0} max={5} step={0.1} onChange={(v) => setH({ arr: v })} format={(v) => (v === 0 ? "0f · instant" : fr(v))} hint="0 = the piece snaps straight to the wall." />
              <Slider label="SDF — soft drop factor" value={h.sdf} min={5} max={41} step={1} onChange={(v) => setH({ sdf: v })} format={(v) => (v >= 41 ? "∞" : `${v}×`)} />
              <Slider label="DCD — DAS cut delay" value={h.dcd} min={0} max={20} step={0.1} onChange={(v) => setH({ dcd: v })} format={fr} hint="Delays DAS after rotating or a new piece spawns, preventing accidental slides." />
              <Toggle label="Cancel DAS on direction change" value={h.cancel} onChange={(v) => setH({ cancel: v })} />
              <div className="pt-4 text-xs leading-relaxed text-dim">
                TETR.IO-style handling. Most top players use ARR 0 with DAS around 5–8 frames and SDF ∞. Replays are always simulated with the original
                player&apos;s handling; coach & seed modes use yours.
              </div>
            </div>
          )}

          {tab === "controls" && (
            <div className="flex flex-col gap-1.5">
              {(Object.keys(KEY_LABELS) as (GameKey | "retry" | "hint")[]).map((a) => (
                <div key={a} className="flex items-center justify-between px-3 py-1.5 hover:bg-white/[0.03]">
                  <span className="text-sm">{KEY_LABELS[a]}</span>
                  <button
                    onClick={() => {
                      sfx.uiClick();
                      setBinding(a);
                    }}
                    className={`flex min-w-[150px] items-center justify-end gap-1.5 border px-2 py-1.5 transition-colors ${binding === a ? "border-ink" : "border-line hover:border-white/25"}`}
                  >
                    {binding === a ? (
                      <span className="text-xs text-ink">press a key…</span>
                    ) : (
                      settings.keys[a].map((c) => (
                        <span key={c} className="kbd">
                          {prettyCode(c)}
                        </span>
                      ))
                    )}
                  </button>
                </div>
              ))}
              <div className="mt-3 px-3 text-xs leading-relaxed text-dim">
                Click a binding, then press a key (up to two per action). Fixed keys: <span className="kbd">Esc</span> menu ·{" "}
                <span className="kbd">Ctrl/⌘ Z</span> undo · <span className="kbd">Ctrl/⌘ ⇧ Z</span> redo · coach <span className="kbd">K</span> place for me ·{" "}
                <span className="kbd">G</span> training wheels.
              </div>
            </div>
          )}

          {tab === "visual" && (
            <div className="divide-y divide-line">
              <div className="py-3">
                <div className="mb-2 text-sm font-medium">Background</div>
                <Segmented<BgSetting>
                  value={settings.bg}
                  onChange={(v) => setSettings({ ...settings, bg: v })}
                  options={[
                    { value: "cycle", label: "Cycle each game" },
                    ...BG_THEMES.map((t) => ({ value: t.id as BgSetting, label: t.label })),
                    { value: "off", label: "Off" },
                  ]}
                />
              </div>
              <Slider label="Background brightness" value={settings.bgIntensity} min={0.2} max={1.3} step={0.05} onChange={(v) => setSettings({ ...settings, bgIntensity: v })} format={(v) => `${Math.round(v * 100)}%`} />
              <Slider label="Particles" value={settings.particles} min={0} max={2} step={0.1} onChange={(v) => setSettings({ ...settings, particles: v })} format={(v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`)} />
              <Slider label="Ghost piece" value={settings.ghost} min={0} max={1} step={0.05} onChange={(v) => setSettings({ ...settings, ghost: v })} format={(v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`)} />
              <Slider label="Grid" value={settings.grid} min={0} max={1} step={0.05} onChange={(v) => setSettings({ ...settings, grid: v })} format={(v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`)} />
              <Toggle label="Board bounce" hint="The board reacts to hard drops and wall hits." value={settings.boardBump} onChange={(v) => setSettings({ ...settings, boardBump: v })} />
              <Toggle label="Clear callouts" hint="QUAD, T-SPIN DOUBLE, B2B, combos…" value={settings.actionText} onChange={(v) => setSettings({ ...settings, actionText: v })} />
              {settings.actionText && (
                <div className="flex items-center justify-between py-2.5">
                  <span>
                    <span className="block text-sm font-medium text-ink">Callout position</span>
                    <span className="mt-0.5 block text-xs text-dim">Left of the board, or right side under NEXT.</span>
                  </span>
                  <Segmented<"left" | "right">
                    value={settings.actionTextSide}
                    onChange={(v) => setSettings({ ...settings, actionTextSide: v })}
                    options={[
                      { value: "left", label: "Left" },
                      { value: "right", label: "Right" },
                    ]}
                  />
                </div>
              )}
              <Toggle label="Countdown" hint="READY · SET · GO before each game. Keys held during it pre-charge DAS." value={settings.countdown} onChange={(v) => setSettings({ ...settings, countdown: v })} />
            </div>
          )}

          {tab === "audio" && (
            <div className="divide-y divide-line">
              <Slider
                label="Sound effects"
                value={settings.volume}
                min={0}
                max={1}
                step={0.01}
                onChange={(v) => {
                  setSettings({ ...settings, volume: v });
                  sfx.ensure();
                  sfx.setVolume(v);
                  sfx.harddrop(10);
                }}
                format={(v) => (v === 0 ? "muted" : `${Math.round(v * 100)}%`)}
              />
              <div className="flex flex-wrap gap-2 pt-4">
                {(
                  [
                    ["Move", () => sfx.move()],
                    ["Rotate", () => sfx.rotate()],
                    ["Hold", () => sfx.hold()],
                    ["Hard drop", () => sfx.harddrop(14)],
                    ["Double", () => sfx.clear(2, "none", -1, 0, false)],
                    ["Quad", () => sfx.clear(4, "none", 1, 1, false)],
                    ["T-spin", () => sfx.clear(2, "full", 2, 2, false)],
                    ["All clear", () => sfx.clear(4, "none", 0, 0, true)],
                    ["Coach miss", () => sfx.coachWrong()],
                  ] as [string, () => void][]
                ).map(([l, f]) => (
                  <button
                    key={l}
                    className="btn btn-sm"
                    onClick={() => {
                      sfx.ensure();
                      f();
                    }}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
          )}

          {tab === "coach" && (
            <div className="divide-y divide-line">
              <label className="block py-3">
                <div className="mb-2 text-sm font-medium">Username on saved replays</div>
                <input
                  className="w-full border border-line bg-black/30 px-3 py-2 text-sm outline-none focus:border-white/40"
                  value={settings.username}
                  maxLength={24}
                  onChange={(e) => setSettings({ ...settings, username: e.target.value })}
                />
              </label>
              <Slider
                label="Auto-reveal hint after"
                value={settings.coachAutoHint}
                min={0}
                max={6}
                onChange={(v) => setSettings({ ...settings, coachAutoHint: v })}
                format={(v) => (v === 0 ? "never" : `${v} miss${v > 1 ? "es" : ""}`)}
              />
              <Toggle label="Training wheels" hint="Always show a faint outline of where the pro put each piece." value={settings.coachGhost} onChange={(v) => setSettings({ ...settings, coachGhost: v })} />
              <Toggle label="Show key sequence in hints" hint="The fastest inputs (finesse) to reach the pro's spot." value={settings.coachKeys} onChange={(v) => setSettings({ ...settings, coachKeys: v })} />
              <Toggle label="Finesse mode" hint="Any piece placed with more key presses than needed is reset, and the right keys are shown. Toggle in game with F." value={settings.finesseMode} onChange={(v) => setSettings({ ...settings, finesseMode: v })} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
