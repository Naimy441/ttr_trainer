import type { NextConfig } from "next";

// Local-only features (Claude review, ./replays on disk) are off on Vercel unless forced on.
const localFeatures = process.env.TTR_LOCAL_FEATURES ?? (process.env.VERCEL ? "0" : "1");

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_LOCAL_FEATURES: localFeatures === "1" ? "1" : "0",
  },
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
