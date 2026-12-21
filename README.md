# TTRTrain

A block-stacking trainer built with Next.js. It follows TETR.IO rules: SRS+ kicks with 180° spins, a seeded 7-bag, DAS/ARR/SDF/DCD handling, and a 30-frame lock delay with 15 resets. It loads `.ttr` replays so you can learn from top players.

```bash
npm run dev   # → http://localhost:3000
```

## Modes
- **40 Lines / Blitz / Zen**: free play with PBs, undo (`Ctrl/⌘+Z`) and redo (`Ctrl/⌘+Shift+Z`).
- **Watch**: replay viewer with scrubbing, speed control, piece stepping (← →), a live input display, per-piece keys and finesse, and an optional "where it lands" ghost (`H`).
- **Coach**: the same pieces as the replay. If you place a piece anywhere other than where the pro did, it is rewound. `H` reveals the pro's spot plus the fastest key sequence, `K` places the piece for you, and `G` toggles training wheels (always show the spot). You can start from any piece (`P` in Watch, or the slider on the replay page).
- **Play the same seed**: race the pro's splits with a live ± pace readout.
- **Pattern drills** (`4` on the home screen): short situations cut from the pro games in your Replays. Pick a stacking style (the well column, e.g. 6-3) and a length (3, 5 or 8 pieces). Each situation gives you the pro's board, hold and queue; place the next pieces where they did (a miss rewinds the piece, `H` / `K` / `G` work as in Coach). Then the next situation loads. A situation is only used when the pro kept that well for all of it and made no new holes. Ones you miss or need a hint on come back 4 situations later (up to twice). `Enter` skips the pause between situations. Drills aren't saved as games.

## Game review (Claude)
- **Review with Claude** from the results screen (`V`), a game row's *Review* button, the replay page (`R`), or inside Watch (`R`).
- An engine pass first rates every placement against every reachable alternative (current and hold piece, one-piece lookahead) and detects the stacking style you are using (6-3, 9-0, …) so moves are judged against your own plan. Claude Opus 5.5 (low effort) then explains each move, picks better placements and recovery moves, and writes a summary.
- It runs through your local **Claude Code** login (`claude -p`), not an API key. Run `claude auth login` once if you haven't. Set `CLAUDE_BIN` if `claude` isn't on the dev server's PATH.
- In Watch, the board shows the move's rating, holes it created, the better placement (`B` toggles), recovery moves and Claude's marks. `M` / `Shift+M` jump between mistakes. Reviews are saved to `replays/reviews/`.

## Replays
- Drop `.ttr` files anywhere (or use *Import .ttr*). They are copied to `replays/library/`.
- Every game you play is saved as a `.ttr` file in `replays/games/` when it ends, when you retry, when you leave to the menu, or when you close the tab. This includes coach runs and runs of a loaded seed.
- Games that used undo or coach rewinds are saved as a clean, synthesized input stream that replays to the same final placements.
- The engine is deterministic and frame-exact: a TETR.IO 40L replay simulates to the same pieces, lines, holds, inputs and score as the original.

## Playing on a phone
On a touch screen the game switches to a mobile layout: the board takes the full width, with hold, time/stats and the next queue in a bar on top. Add `?mobile=1` (or `?mobile=0`) to the URL to force it either way.

| Gesture | Action |
| --- | --- |
| Drag left / right | Move (the piece follows your finger) |
| Tap right half | Rotate clockwise |
| Tap left half | Rotate counter-clockwise |
| Swipe up | Hold |
| Two-finger swipe up | Undo (the game then doesn't count for a PB) |
| Flick down | Hard drop |
| Drag down slowly | Soft drop, until you lift your finger |

Drag sensitivity and the hard-drop flick speed are in **Settings → Touch**. Use *Add to Home Screen* to install it as an app (full screen, no browser bars).

## Deploying (Vercel)
Import the repo in Vercel with the default Next.js settings; nothing else is required. On Vercel (`VERCEL` is set at build time) the local-only features are turned off:
- **Claude review** is hidden, since it needs your local `claude` login.
- **Replays** are stored in each visitor's browser (IndexedDB), not in `replays/`, because the server filesystem is read-only.

Set `TTR_LOCAL_FEATURES=1` or `0` to override this. `npm run dev` locally keeps everything on. The `ttrtrain-web` entry in `.claude/launch.json` runs the dev server with them off, the way the site behaves on Vercel.
