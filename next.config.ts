import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Load each page on its first visit, not all of them at startup. Small hosting
  // plans have a fraction of a CPU, and loading every page there delays startup.
  experimental: { preloadEntriesOnStart: false },
};

export default nextConfig;
