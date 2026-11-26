// Browser helpers for /api/review.
import type { GameReview } from "./types";

export interface ReviewProgress {
  stage: "engine" | "ai" | "done";
  done: number;
  total: number;
  chars: number;
}

export async function loadReview(kind: "game" | "library", id: string): Promise<GameReview | null> {
  try {
    const r = await fetch(`/api/review?kind=${kind}&id=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as GameReview;
    return j?.version === 1 ? j : null;
  } catch {
    return null;
  }
}

export async function hasSavedReview(kind: "game" | "library", id: string): Promise<boolean> {
  try {
    const r = await fetch(`/api/review?kind=${kind}&id=${encodeURIComponent(id)}&check=1`, { cache: "no-store" });
    return r.ok && (await r.json()).exists === true;
  } catch {
    return false;
  }
}

export async function runReview(
  kind: "game" | "library",
  id: string,
  onProgress: (p: ReviewProgress) => void,
  signal?: AbortSignal
): Promise<GameReview> {
  let res: Response;
  try {
    res = await fetch(`/api/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, id }),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new Error("Couldn't reach the review server. Is the dev server running?");
  }
  if (!res.ok || !res.body) {
    const j = await res.json().catch(() => null);
    throw new Error(j?.error ?? `Review request failed (${res.status}).`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.t === "progress") onProgress(ev);
      else if (ev.t === "done") return ev.review as GameReview;
      else if (ev.t === "error") throw new Error(ev.message);
    }
    if (done) break;
  }
  throw new Error("The review stream ended unexpectedly.");
}
