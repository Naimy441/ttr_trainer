// Client-side replay storage. Primary: Next.js route writing real .ttr files to ./replays.
// Fallback (e.g. static hosting): IndexedDB.
import { LOCAL_FEATURES } from "./features";

export type StoreKind = "game" | "library";

export interface StoredMeta {
  username: string;
  gamemode: string;
  date: string | null;
  finalTimeMs: number | null;
  pps: number | null;
  lines: number | null;
  pieces: number | null;
  score: number | null;
  reason: string | null;
  source: string | null;
  synthesized: boolean;
}

export interface StoredItem {
  id: string;
  name: string;
  size: number;
  mtime: number;
  meta: StoredMeta | null;
  /** A Claude review has been generated for this replay. */
  reviewed?: boolean;
}

let serverOk: boolean | null = LOCAL_FEATURES ? null : false;

// ---------- IndexedDB fallback ----------
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open("ttrtrain", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("game");
      r.result.createObjectStore("library");
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbOp<T>(kind: StoreKind, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(kind, mode);
    const req = fn(tx.objectStore(kind));
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

function summarize(text: string): StoredMeta | null {
  try {
    const raw = JSON.parse(text);
    const stats = raw?.replay?.results?.stats ?? raw?.endcontext ?? {};
    const user = raw.users?.[0] ?? raw.user ?? {};
    return {
      username: user.username ?? "unknown",
      gamemode: raw.gamemode ?? raw.gametype ?? "custom",
      date: raw.ts ?? null,
      finalTimeMs: stats.finaltime ?? null,
      pps: raw?.replay?.results?.aggregatestats?.pps ?? null,
      lines: stats.lines ?? null,
      pieces: stats.piecesplaced ?? null,
      score: stats.score ?? null,
      reason: raw?.replay?.results?.gameoverreason ?? null,
      source: raw?.replay?.options?.ttrtrain?.source ?? null,
      synthesized: !!raw?.replay?.options?.ttrtrain?.synthesized,
    };
  } catch {
    return null;
  }
}

export async function listReplays(kind: StoreKind): Promise<{ items: StoredItem[]; where: string }> {
  if (serverOk !== false) {
    try {
      const r = await fetch(`/api/replays?kind=${kind}`, { cache: "no-store" });
      if (r.ok) {
        serverOk = true;
        const j = await r.json();
        return { items: j.items, where: j.dir };
      }
    } catch {}
    serverOk = false;
  }
  const keys = (await idbOp(kind, "readonly", (s) => s.getAllKeys())) as string[];
  const items: StoredItem[] = [];
  for (const k of keys) {
    const v = (await idbOp(kind, "readonly", (s) => s.get(k))) as { content: string; mtime: number };
    items.push({ id: k, name: k.replace(/\.ttr$/, ""), size: v.content.length, mtime: v.mtime, meta: summarize(v.content) });
  }
  items.sort((a, b) => b.mtime - a.mtime);
  return { items, where: "browser storage" };
}

export async function readReplay(kind: StoreKind, id: string): Promise<string> {
  if (serverOk !== false) {
    try {
      const r = await fetch(`/api/replays?kind=${kind}&id=${encodeURIComponent(id)}`, { cache: "no-store" });
      if (r.ok) return await r.text();
    } catch {}
  }
  const v = (await idbOp(kind, "readonly", (s) => s.get(id))) as { content: string } | undefined;
  if (!v) throw new Error("Replay not found");
  return v.content;
}

export async function saveReplay(kind: StoreKind, name: string, content: string): Promise<{ id: string; path?: string }> {
  if (serverOk !== false) {
    try {
      const r = await fetch(`/api/replays`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, name, content }),
        keepalive: content.length < 60000,
      });
      if (r.ok) {
        serverOk = true;
        return await r.json();
      }
    } catch {}
    serverOk = false;
  }
  let id = name.replace(/\.ttr$/i, "") + ".ttr";
  const existing = (await idbOp(kind, "readonly", (s) => s.getAllKeys())) as string[];
  for (let i = 2; existing.includes(id); i++) id = `${name} (${i}).ttr`;
  await idbOp(kind, "readwrite", (s) => s.put({ content, mtime: Date.now() }, id));
  return { id };
}

export async function deleteReplay(kind: StoreKind, id: string): Promise<void> {
  if (serverOk !== false) {
    try {
      const r = await fetch(`/api/replays?kind=${kind}&id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (r.ok) return;
    } catch {}
  }
  await idbOp(kind, "readwrite", (s) => s.delete(id));
}

export function downloadText(name: string, content: string) {
  const blob = new Blob([content], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name.endsWith(".ttr") ? name : name + ".ttr";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function fmtTime(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const m = Math.floor(ms / 60000);
  const s = (ms % 60000) / 1000;
  return `${m}:${s.toFixed(3).padStart(6, "0")}`;
}
