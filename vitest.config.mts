import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./tests/setup.ts"],
    fileParallelism: false,
    testTimeout: 30000,
    // Each file builds a fresh, fully seeded database in beforeAll.
    hookTimeout: 120000,
  },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
