// Features that need the local machine: the Claude review (runs `claude -p`) and saving replays
// as real files under ./replays. They are off on Vercel, where the filesystem is read-only and
// there is no Claude login; replays then live in the browser (IndexedDB).
// Override with TTR_LOCAL_FEATURES=1 / 0 at build time.
export const LOCAL_FEATURES = process.env.NEXT_PUBLIC_LOCAL_FEATURES === "1";
