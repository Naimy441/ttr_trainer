import { promises as fs } from "fs";
import path from "path";
import { LOCAL_FEATURES } from "@/lib/features";
import { analyze, parseTTR } from "@/lib/engine/replay";
import { ReviewError, reviewGame } from "@/lib/review/ai";

// Post-game reviews are cached as JSON next to the replays:
//   replays/reviews/<kind>__<replay id>.json
// POST streams NDJSON progress events and ends with {t:"done", review} or {t:"error", message}.

export const maxDuration = 300;

const ROOT = path.join(process.cwd(), "replays");
// Off on the hosted site: the browser keeps replays in IndexedDB instead.
const off = () => Response.json({ error: "disabled" }, { status: 404 });
type Kind = "game" | "library";
const kindOf = (v: unknown): Kind | null => (v === "game" || v === "library" ? v : null);

function safeId(id: unknown): string | null {
  if (typeof id !== "string" || !id) return null;
  const b = path.basename(id);
  if (b !== id || !b.endsWith(".ttr") || b.startsWith(".")) return null;
  return b;
}
const replayPath = (kind: Kind, id: string) => path.join(ROOT, kind === "game" ? "games" : "library", id);
const reviewPath = (kind: Kind, id: string) => path.join(ROOT, "reviews", `${kind}__${id.replace(/\.ttr$/, "")}.json`);

export async function GET(request: Request) {
  if (!LOCAL_FEATURES) return off();
  const url = new URL(request.url);
  const kind = kindOf(url.searchParams.get("kind"));
  const id = safeId(url.searchParams.get("id"));
  if (!kind || !id) return Response.json({ error: "bad request" }, { status: 400 });
  if (url.searchParams.has("check")) {
    const exists = await fs.access(reviewPath(kind, id)).then(
      () => true,
      () => false
    );
    return Response.json({ exists });
  }
  try {
    const text = await fs.readFile(reviewPath(kind, id), "utf8");
    return new Response(text, { headers: { "content-type": "application/json" } });
  } catch {
    return Response.json({ error: "not found" }, { status: 404 });
  }
}

export async function POST(request: Request) {
  if (!LOCAL_FEATURES) return off();
  const body = await request.json().catch(() => null);
  const kind = kindOf(body?.kind);
  const id = safeId(body?.id);
  if (!kind || !id) return Response.json({ error: "bad request" }, { status: 400 });
  let text: string;
  try {
    text = await fs.readFile(replayPath(kind, id), "utf8");
  } catch {
    return Response.json({ error: "Replay not found on disk." }, { status: 404 });
  }

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      let closed = false;
      const send = (o: unknown) => {
        if (closed) return;
        try {
          ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n"));
        } catch {
          closed = true;
        }
      };
      let last = 0;
      try {
        const rep = parseTTR(text, id);
        const an = analyze(rep);
        const review = await reviewGame(rep, an, { kind, id, own: kind === "game" }, (p) => {
          const now = Date.now();
          if (p.stage === "ai" && now - last < 150) return;
          last = now;
          send({ t: "progress", ...p });
        });
        await fs.mkdir(path.join(ROOT, "reviews"), { recursive: true });
        await fs.writeFile(reviewPath(kind, id), JSON.stringify(review), "utf8");
        send({ t: "done", review });
      } catch (e) {
        const message = e instanceof ReviewError ? e.message : `Review failed: ${(e as Error).message}`;
        console.error("[review]", e);
        send({ t: "error", message, code: e instanceof ReviewError ? e.code : "api" });
      } finally {
        closed = true;
        try {
          ctrl.close();
        } catch {}
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}
