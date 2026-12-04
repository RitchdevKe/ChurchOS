import "dotenv/config";
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";

/**
 * Local development PostgreSQL (from the `embedded-postgres` npm package).
 * Run `npm run db:start` in its own terminal and leave it running.
 *
 * Data lives OUTSIDE the project folder (default %LOCALAPPDATA%\ChurchOS\pgdata)
 * because OneDrive syncing a live database directory can corrupt it.
 * Development only: production uses a managed/hardened PostgreSQL server.
 */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");
const url = new URL(adminUrl);

const dataDir = process.env.PGDATA_DIR
  ?? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share"), "ChurchOS", "pgdata");

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  port: Number(url.port || 5432),
  persistent: true, // NEVER false: false deletes the data directory on stop.
  initdbFlags: ["--encoding=UTF8", "--locale=C", "--auth=scram-sha-256"],
  postgresFlags: ["-c", "timezone=Africa/Nairobi", "-c", "listen_addresses=localhost"],
  onLog: () => {},
  onError: (e) => console.error(String(e)),
});

async function main() {
  if (!existsSync(path.join(dataDir, "PG_VERSION"))) {
    mkdirSync(path.dirname(dataDir), { recursive: true });
    console.log(`Initialising a new database cluster in ${dataDir} ...`);
    await pg.initialise();
  }
  await pg.start();
  console.log(`PostgreSQL is running on localhost:${url.port || 5432} (data: ${dataDir}). Press Ctrl+C to stop.`);

  const stop = async () => {
    console.log("Stopping PostgreSQL ...");
    await pg.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  setInterval(() => {}, 1 << 30); // keep the process alive
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
