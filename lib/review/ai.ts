// Server-only: asks Claude (through the local Claude Code CLI) to explain the engine's findings. Chunks run in parallel with a separate summary call.
import { spawn } from "child_process";
import os from "os";
import { z } from "zod";
import type { Analysis, ParsedReplay } from "../engine/replay";
import { MAX_REVIEW_PIECES, THRESHOLDS, moveAccuracy, planAfter, runEngine } from "./analyze";
import { SYSTEM_PROMPT, moveBlock, styleText } from "./prompt";
import { fromHuman, GameReview, GameSummary, MoveReview, RATINGS, Rating } from "./types";

export const REVIEW_MODEL = "claude-opus-5-5";
const CHUNK = 30;
const CONCURRENCY = 6;

const RatingZ = z.enum(RATINGS as [Rating, ...Rating[]]);
const Letter = z.enum(["A", "B", "C"]);

const MoveZ = z.object({
  piece: z.number().int().describe("Piece number as shown (#n)"),
  rating: RatingZ,
  comment: z.string(),
  idea: z.string().nullable(),
  better: z.object({ candidate: Letter, why: z.string() }).nullable(),
  fix: z.object({ candidate: Letter.nullable(), how: z.string() }).nullable(),
  marks: z.array(
    z.object({
      col: z.number().int(),
      row: z.number().int(),
      kind: z.enum(["hole", "problem", "target", "idea"]),
      label: z.string().nullable(),
    })
  ),
  columns: z.array(z.object({ col: z.number().int(), kind: z.enum(["well", "keep-clear", "overstacked"]) })),
});
const ChunkZ = z.object({ moves: z.array(MoveZ) });

const SummaryZ = z.object({
  headline: z.string().describe("One punchy sentence verdict"),
  overview: z.string().describe("3-5 sentences: how the game went and the single biggest lever for improvement"),
  style: z.object({
    label: z.string().describe("e.g. 6-3, 9-0, 7-2, no fixed well"),
    verdict: z.string().describe("1-2 sentences on how well the player executed their own style"),
  }),
  strengths: z.array(z.string()).describe("2-4 specific strengths"),
  weaknesses: z.array(z.string()).describe("2-4 specific, recurring weaknesses"),
  phases: z.array(z.object({ from: z.number().int(), to: z.number().int(), title: z.string(), note: z.string() })).describe("2-4 phases of the game by piece number"),
  keyMoments: z.array(z.object({ piece: z.number().int(), title: z.string(), note: z.string() })).describe("3-6 turning points by piece number"),
  drills: z.array(z.object({ title: z.string(), detail: z.string() })).describe("2-3 concrete practice drills"),
});

export interface Progress {
  stage: "engine" | "ai" | "done";
  done: number;
  total: number;
  chars: number;
}

export class ReviewError extends Error {
  constructor(
    message: string,
    public code: "auth" | "refusal" | "api" | "parse" = "api"
  ) {
    super(message);
  }
}

/**
 * Runs one prompt through the local Claude Code CLI (`claude -p`), so reviews use your Claude Code login
 * instead of an API key. Structured output is enforced with --json-schema and validated again with zod.
 */
function callClaude<T extends z.ZodType>(schema: T, content: string, onChars: (n: number) => void): Promise<z.infer<T>> {
  const jsonSchema = z.toJSONSchema(schema, { target: "draft-7" });
  const args = [
    "-p",
    "--model",
    REVIEW_MODEL,
    "--effort",
    "low",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--json-schema",
    JSON.stringify(jsonSchema),
    "--system-prompt",
    SYSTEM_PROMPT,
    "--tools",
    "",
    "--strict-mcp-config",
    "--no-session-persistence",
  ];
  const env = { ...process.env };
  // never fall back to API-key billing, and don't look like a nested Claude Code session
  delete env.ANTHROPIC_API_KEY;
  delete env.CLAUDECODE;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(/*turbopackIgnore: true*/ process.env.CLAUDE_BIN || "claude", args, { cwd: os.tmpdir(), env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      reject(new ReviewError(`Couldn't start Claude Code: ${(e as Error).message}`, "auth"));
      return;
    }
    let buf = "";
    let stderr = "";
    let result: { is_error?: boolean; result?: string; structured_output?: unknown; subtype?: string } | null = null;
    const timer = setTimeout(() => child.kill("SIGTERM"), 10 * 60 * 1000);
    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        new ReviewError(
          e.code === "ENOENT" ? "Claude Code (the `claude` command) wasn't found on PATH. Install it, or set CLAUDE_BIN to its path." : `Claude Code failed: ${e.message}`,
          "auth"
        )
      );
    });
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.type === "stream_event") {
          const dl = ev.event?.delta;
          const n = (dl?.text?.length ?? 0) + (dl?.partial_json?.length ?? 0);
          if (n) onChars(n);
        } else if (ev.type === "result") result = ev;
      }
    });
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      if (!result) {
        reject(new ReviewError(`Claude Code exited (${code ?? "killed"}) without a result.${stderr ? " " + stderr.trim().slice(0, 300) : ""}`));
        return;
      }
      if (result.is_error) {
        const msg = String(result.result ?? result.subtype ?? "unknown error");
        if (/not logged in|\/login|authenticat|oauth/i.test(msg))
          reject(new ReviewError("Claude Code isn't logged in on this computer. Run `claude auth login` in a terminal, sign in, then click Try again (no restart needed).", "auth"));
        else if (/refus|declin/i.test(msg)) reject(new ReviewError("Claude declined to review this game.", "refusal"));
        else reject(new ReviewError(`Claude Code error: ${msg.slice(0, 300)}`));
        return;
      }
      let raw: unknown = result.structured_output;
      if (raw == null && typeof result.result === "string") {
        try {
          raw = JSON.parse(result.result.replace(/^```(?:json)?\s*|\s*```$/g, ""));
        } catch {}
      }
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        reject(new ReviewError("Couldn't read Claude's review output. Try again.", "parse"));
        return;
      }
      resolve(parsed.data);
    });
    child.stdin.end(content);
  });
}

async function pool<T>(jobs: (() => Promise<T>)[], n: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
      }
    })
  );
  return out;
}

const fmtMs = (ms: number) => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, "0")}`;

export async function reviewGame(
  rep: ParsedReplay,
  an: Analysis,
  ref: { kind: "game" | "library"; id: string; own: boolean },
  onProgress: (p: Progress) => void
): Promise<GameReview> {
  onProgress({ stage: "engine", done: 0, total: 0, chars: 0 });
  const eng = runEngine(rep, an);
  const st = an.engine.s.stats;
  const timeMs = (an.endTime * 1000) / 60;
  const n = eng.moves.length;
  if (n < 3) throw new ReviewError("This game is too short to review.", "parse");

  const counts = Object.fromEntries(RATINGS.map((r) => [r, 0])) as Record<Rating, number>;
  const stats = {
    pieces: st.pieces,
    lines: st.lines,
    timeMs,
    pps: st.pieces / Math.max(0.01, timeMs / 1000),
    kpp: st.inputs / Math.max(1, st.pieces),
    finesse: (st.perfectPieces / Math.max(1, st.pieces)) * 100,
    holds: st.holds,
    reason: an.engine.s.over ?? rep.meta.reason ?? "ended",
  };
  const who = ref.own
    ? "This is the reader's own game: address them as \"you\"."
    : `This game was played by ${rep.meta.username}; the reader is studying it. Refer to the player as "${rep.meta.username}" and explain what the reader can learn.`;
  const context = `${who}
${styleText(eng.style, rep.mode === "40l" ? "40 Lines sprint" : rep.mode === "blitz" ? "Blitz (2 minutes, score attack)" : "Zen")}
Result: ${stats.reason === "clear" ? `finished 40 lines in ${fmtMs(timeMs)}` : `${stats.lines} lines, ${st.score} points, ended by ${stats.reason}`}. ${st.pieces} pieces, ${stats.pps.toFixed(2)} pieces/s, ${stats.kpp.toFixed(2)} keys/piece, finesse ${stats.finesse.toFixed(1)}%, ${st.holds} holds, ${st.quads} quads, ${st.tspins} T-spins.`;

  const holdNext = (i: number) => {
    const s = an.pieceSnaps[i];
    return `hold ${s.hold ? s.hold.toUpperCase() : "empty"}, next ${s.queue.slice(0, 5).join("").toUpperCase()}`;
  };

  // look-ahead plan after the better move for errors, after the played move otherwise (same as the board shows)
  const planFor = (i: number) => {
    const m = eng.moves[i];
    const s = an.pieceSnaps[i];
    const a = m.candidates[0];
    const useA = !!a && m.loss > THRESHOLDS.good;
    const first = useA ? a : m.played;
    try {
      const steps = planAfter(
        s.board,
        { current: s.piece?.type ?? m.type, hold: s.hold, queue: s.queue },
        { cells: first.cells, hold: first.hold },
        { well: m.well, mode: rep.mode, allow180: rep.opts.allow180 }
      );
      return { after: useA ? "A" : "P", steps };
    } catch {
      return undefined;
    }
  };

  // ---------------- chunk jobs
  const chunks: [number, number][] = [];
  for (let a = 0; a < n; a += CHUNK) chunks.push([a, Math.min(n, a + CHUNK)]);
  let done = 0,
    chars = 0;
  const total = chunks.length + 1;
  const tick = (d: number) => {
    chars += d;
    onProgress({ stage: "ai", done, total, chars });
  };
  onProgress({ stage: "ai", done, total, chars });

  const chunkJobs = chunks.map(([a, b]) => async () => {
    const blocks: string[] = [];
    for (let i = a; i < b; i++) blocks.push(moveBlock(eng.moves[i], eng.boards[i], holdNext(i), true, planFor(i)));
    if (b < n) blocks.push(`(Context only, do not review) ${moveBlock(eng.moves[b], eng.boards[b], holdNext(b), false)}`);
    const content = `${context}

Review pieces #${a + 1} to #${b} below. Return exactly one entry in "moves" for each of those pieces, in order.

${blocks.join("\n\n")}`;
    try {
      const r = await callClaude(ChunkZ, content, tick);
      return r.moves;
    } finally {
      done++;
      onProgress({ stage: "ai", done, total, chars });
    }
  });

  const summaryJob = async () => {
    const table = eng.moves
      .map(
        (m) =>
          `#${m.i + 1} ${m.type.toUpperCase()}${m.held ? "(h)" : ""} ${m.rating}${m.loss >= 1 ? ` -${m.loss.toFixed(1)}` : ""} h${m.maxH}${m.holesBefore ? ` holes${m.holesBefore}` : ""}${m.newHoles.length ? ` +${m.newHoles.length}hole` : ""}${m.lines ? ` clear${m.lines}` : ""}${m.faults ? ` f${m.faults}` : ""}${m.softDropped ? " sd" : ""} ${(m.thinkMs / 1000).toFixed(2)}s`
      )
      .join("\n");
    const worst = [...eng.moves]
      .sort((x, y) => y.loss - x.loss)
      .slice(0, 6)
      .sort((x, y) => x.i - y.i);
    const worstTxt = worst.map((m) => moveBlock(m, eng.boards[m.i], holdNext(m.i), true)).join("\n\n");
    const content = `${context}

Write the game summary. Use piece numbers (#n) for phases and key moments. Base strengths/weaknesses on recurring patterns across the whole game, not single moves.

Every piece (rating, -loss, h = stack height before, holes = existing holes, +hole = holes created, clearN, fN = wasted keys, sd = soft drop, decision time):
${table}

The engine's six costliest moves in detail:
${worstTxt}`;
    try {
      return await callClaude(SummaryZ, content, tick);
    } finally {
      done++;
      onProgress({ stage: "ai", done, total, chars });
    }
  };

  const [summary, chunkResults] = await Promise.all([
    summaryJob(),
    pool(chunkJobs, CONCURRENCY - 1),
  ]);

  // ---------------- merge & validate
  const byPiece = new Map<number, z.infer<typeof MoveZ>>();
  for (const list of chunkResults) for (const m of list) byPiece.set(m.piece - 1, m);
  const inBoard = (col: number, row: number) => col >= 1 && col <= 10 && row >= 1 && row <= 20;
  const moves: MoveReview[] = eng.moves.map((em, i) => {
    const m = byPiece.get(i);
    if (!m) return { rating: em.rating, comment: "", idea: null, better: null, fix: null, marks: [], columns: [], ai: false };
    const letters = new Set(em.candidates.map((c) => c.id));
    const nextLetters = new Set(eng.moves[i + 1]?.candidates.map((c) => c.id) ?? []);
    return {
      rating: m.rating,
      comment: m.comment,
      idea: m.idea,
      better: m.better && letters.has(m.better.candidate) ? m.better : null,
      fix: m.fix ? { how: m.fix.how, candidate: m.fix.candidate && nextLetters.has(m.fix.candidate) ? m.fix.candidate : null } : null,
      marks: m.marks
        .filter((k) => inBoard(k.col, k.row))
        .slice(0, 6)
        .map((k) => {
          const [x, y] = fromHuman(k.col, k.row);
          return { x, y, kind: k.kind, label: k.label };
        }),
      columns: m.columns.filter((c) => c.col >= 1 && c.col <= 10).map((c) => ({ x: c.col - 1, kind: c.kind })),
      ai: true,
    };
  });
  for (const m of moves) counts[m.rating]++;
  const acc = eng.moves.reduce((a, m, i) => {
    // Claude's upgrades/downgrades nudge accuracy so the number agrees with the ratings shown
    const r = moves[i].rating;
    const T = THRESHOLDS;
    const l =
      r === "brilliant" || r === "great" || r === "best"
        ? 0
        : r === "excellent"
          ? Math.min(m.loss, T.excellent)
          : r === "good"
            ? Math.min(Math.max(m.loss, T.excellent), T.good)
            : Math.max(m.loss, r === "inaccuracy" ? T.good : r === "mistake" ? T.inaccuracy : T.mistake);
    return a + moveAccuracy(l);
  }, 0);
  const sum: GameSummary = {
    ...summary,
    keyMoments: summary.keyMoments.filter((k) => k.piece >= 1 && k.piece <= n).map((k) => ({ ...k, piece: k.piece - 1 })),
    phases: summary.phases.map((p) => ({ ...p, from: Math.max(0, p.from - 1), to: Math.min(n - 1, p.to - 1) })),
  };

  onProgress({ stage: "done", done: total, total, chars });
  return {
    version: 1,
    replay: { kind: ref.kind, id: ref.id },
    createdAt: new Date().toISOString(),
    model: REVIEW_MODEL,
    mode: rep.mode,
    player: rep.meta.username,
    stats,
    style: eng.style,
    accuracy: Math.round((acc / n) * 10) / 10,
    counts,
    engine: eng.moves,
    moves,
    summary: sum,
    truncated: eng.truncated,
    warnings: eng.truncated ? [`Only the first ${MAX_REVIEW_PIECES} pieces were reviewed.`] : [],
  };
}

