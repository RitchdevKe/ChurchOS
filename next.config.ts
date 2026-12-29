import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Load each page on its first visit, not all of them at startup. Small hosting
  // plans have a fraction of a CPU, and loading every page there delays startup.
  experimental: {
    preloadEntriesOnStart: false,
    // Bank statement files (2 MB at most, checked in the action).
    serverActions: { bodySizeLimit: "3mb" },
  },
};

export default nextConfig;
