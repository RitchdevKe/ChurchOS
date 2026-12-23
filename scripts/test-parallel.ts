import "dotenv/config";
import { spawn } from "node:child_process";

/**
 * Runs the whole test suite in shards at the same time. Each shard has its own
 * database (church_os_test_1, _2, ...), so shards never see each other's data.
 * `npm test` still runs everything one file at a time in the single test database.
 */
const SHARDS = Number(process.env.TEST_SHARDS ?? 6);

function shardUrl(name: "TEST_DATABASE_URL" | "TEST_DATABASE_ADMIN_URL", n: number) {
  const url = new URL(process.env[name] ?? "");
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Tests wipe their database, so they only run against a local server.");
  url.pathname = `${url.pathname}_${n}`;
  return url.toString();
}

function run(n: number) {
  return new Promise<{ n: number; code: number; out: string }>((resolve) => {
    let out = "";
    const child = spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", `--shard=${n}/${SHARDS}`], {
      env: { ...process.env, TEST_DATABASE_URL: shardUrl("TEST_DATABASE_URL", n), TEST_DATABASE_ADMIN_URL: shardUrl("TEST_DATABASE_ADMIN_URL", n) },
    });
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("close", (code) => resolve({ n, code: code ?? 1, out }));
  });
}

async function main() {
  const results = await Promise.all(Array.from({ length: SHARDS }, (_, i) => run(i + 1)));
  for (const r of results) console.log(`\n===== shard ${r.n}/${SHARDS}: ${r.code === 0 ? "passed" : "FAILED"} =====\n${r.out.trim()}`);
  process.exit(results.every((r) => r.code === 0) ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
