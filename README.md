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

## Replays
- Drop `.ttr` files anywhere (or use *Import .ttr*). They are copied to `replays/library/`.
- Every game you play is saved as a `.ttr` file in `replays/games/` when it ends, when you retry, when you leave to the menu, or when you close the tab. This includes coach runs and runs of a loaded seed.
- Games that used undo or coach rewinds are saved as a clean, synthesized input stream that replays to the same final placements.
- The engine is deterministic and frame-exact: a TETR.IO 40L replay simulates to the same pieces, lines, holds, inputs and score as the original.
