import { promises as fs } from "fs";
import path from "path";
import { LOCAL_FEATURES } from "@/lib/features";

// Replays are stored as plain .ttr files:
//   replays/games/    every game you play (auto-saved)
//   replays/library/  replays you import (pro games etc.)

const ROOT = path.join(process.cwd(), "replays");
// Off on the hosted site: the browser keeps replays in IndexedDB instead.
const off = () => Response.json({ error: "disabled" }, { status: 404 });
type Kind = "game" | "library";

function dirFor(kind: Kind) {
  return path.join(ROOT, kind === "game" ? "games" : "library");
}

function safeId(id: string | null): string | null {
  if (!id) return null;
  const b = path.basename(id);
  if (b !== id || !b.endsWith(".ttr") || b.startsWith(".")) return null;
  return b;
}

function kindOf(v: string | null): Kind | null {
  return v === "game" || v === "library" ? v : null;
}

function summarize(text: string) {
  try {
    const raw = JSON.parse(text);
    const stats = raw?.replay?.results?.stats ?? raw?.endcontext ?? {};
    const user = raw.users?.[0] ?? raw.user ?? {};
    const opts = raw?.replay?.options ?? {};
    return {
      username: user.username ?? "unknown",
      gamemode: raw.gamemode ?? raw.gametype ?? "custom",
      date: raw.ts ?? null,
      finalTimeMs: stats.finaltime ?? stats.finalTime ?? null,
      pps: raw?.replay?.results?.aggregatestats?.pps ?? null,
      lines: stats.lines ?? null,
      pieces: stats.piecesplaced ?? null,
      score: stats.score ?? null,
      reason: raw?.replay?.results?.gameoverreason ?? stats.gameoverreason ?? null,
      source: opts?.ttrtrain?.source ?? null,
      synthesized: !!opts?.ttrtrain?.synthesized,
    };
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  if (!LOCAL_FEATURES) return off();
  const url = new URL(request.url);
  const kind = kindOf(url.searchParams.get("kind"));
  if (!kind) return Response.json({ error: "bad kind" }, { status: 400 });
  const dir = dirFor(kind);
  const id = url.searchParams.get("id");
  if (id) {
    const sid = safeId(id);
    if (!sid) return Response.json({ error: "bad id" }, { status: 400 });
    try {
      const text = await fs.readFile(path.join(dir, sid), "utf8");
      return new Response(text, { headers: { "content-type": "application/json" } });
    } catch {
      return Response.json({ error: "not found" }, { status: 404 });
    }
  }
  await fs.mkdir(dir, { recursive: true });
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".ttr"));
  // reviews live in replays/reviews/<kind>__<name>.json
  const reviewed = new Set(await fs.readdir(path.join(ROOT, "reviews")).catch(() => [] as string[]));
  const items = await Promise.all(
    files.map(async (f) => {
      const p = path.join(dir, f);
      const [st, text] = await Promise.all([fs.stat(p), fs.readFile(p, "utf8")]);
      const name = f.replace(/\.ttr$/, "");
      return { id: f, name, size: st.size, mtime: st.mtimeMs, meta: summarize(text), reviewed: reviewed.has(`${kind}__${name}.json`) };
    })
  );
  items.sort((a, b) => b.mtime - a.mtime);
  return Response.json({ items, dir: path.relative(process.cwd(), dir) });
}

export async function POST(request: Request) {
  if (!LOCAL_FEATURES) return off();
  const body = await request.json().catch(() => null);
  const kind = kindOf(body?.kind);
  if (!kind || typeof body?.content !== "string") return Response.json({ error: "bad request" }, { status: 400 });
  if (body.content.length > 30_000_000) return Response.json({ error: "too large" }, { status: 413 });
  const dir = dirFor(kind);
  await fs.mkdir(dir, { recursive: true });
  let base = String(body.name ?? "replay")
    .replace(/\.ttr$/i, "")
    .replace(/[^a-zA-Z0-9 _.\-()]+/g, "_")
    .slice(0, 80)
    .trim();
  if (!base || base.startsWith(".")) base = "replay";
  let name = `${base}.ttr`;
  for (let i = 2; ; i++) {
    try {
      await fs.access(path.join(dir, name));
      if (kind === "library") {
        // identical file already imported? reuse it
        const existing = await fs.readFile(path.join(dir, name), "utf8");
        if (existing === body.content) return Response.json({ id: name, existed: true });
      }
      name = `${base} (${i}).ttr`;
    } catch {
      break;
    }
  }
  await fs.writeFile(path.join(dir, name), body.content, "utf8");
  return Response.json({ id: name, path: path.relative(process.cwd(), path.join(dir, name)) });
}

export async function DELETE(request: Request) {
  if (!LOCAL_FEATURES) return off();
  const url = new URL(request.url);
  const kind = kindOf(url.searchParams.get("kind"));
  const id = safeId(url.searchParams.get("id"));
  if (!kind || !id) return Response.json({ error: "bad request" }, { status: 400 });
  try {
    await fs.unlink(path.join(dirFor(kind), id));
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "not found" }, { status: 404 });
  }
}
