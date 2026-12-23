import postgres from "postgres";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const MIGRATIONS_DIR = path.resolve(__dirname, "../../db/migrations");
export const APP_ROLE = "churchos_app";

function quoteLiteral(s: string) {
  return "'" + s.replace(/'/g, "''") + "'";
}

/**
 * Create the target database and the app role if they do not exist (connects to `postgres`).
 * Both belong to the whole server, so a lock keeps parallel runs (test shards) from colliding.
 * A reset happens under the same lock: dropping the schema locks every table in it, and several
 * drops at once exhaust the server's shared lock table ("out of shared memory").
 */
async function ensureDatabase(adminUrl: string, appPassword: string, reset: boolean) {
  const url = new URL(adminUrl);
  const dbName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!/^[a-z0-9_]+$/.test(dbName)) throw new Error(`Unsafe database name: ${dbName}`);
  url.pathname = "/postgres";
  const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    await sql`SELECT pg_advisory_lock(7204501)`; // released when this connection ends
    const rows = await sql`SELECT 1 FROM pg_database WHERE datname = ${dbName}`;
    if (rows.length === 0) await sql.unsafe(`CREATE DATABASE ${dbName}`);
    // Restricted application role: not superuser, no BYPASSRLS, not table owner.
    const role = await sql`SELECT rolsuper OR rolbypassrls AS unsafe FROM pg_roles WHERE rolname = ${APP_ROLE}`;
    if (role.length === 0) {
      await sql.unsafe(`CREATE ROLE ${APP_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${quoteLiteral(appPassword)}`);
    } else {
      // Hosted servers (Supabase) give no superuser, and only one may even restate these attributes,
      // so they are changed only when wrong. That fails, rightly, if we lack the right to fix it.
      if (role[0].unsafe) await sql.unsafe(`ALTER ROLE ${APP_ROLE} NOSUPERUSER NOBYPASSRLS`);
      await sql.unsafe(`ALTER ROLE ${APP_ROLE} LOGIN PASSWORD ${quoteLiteral(appPassword)}`);
    }
    if (reset) {
      const target = postgres(adminUrl, { max: 1, onnotice: () => {} });
      try {
        await target.unsafe(`DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;`);
      } finally {
        await target.end();
      }
    }
  } finally {
    await sql.end();
  }
}

export async function migrate(opts: { adminUrl: string; appPassword: string; reset?: boolean; log?: (m: string) => void }) {
  const log = opts.log ?? (() => {});
  if (!opts.appPassword || opts.appPassword.length < 12) {
    throw new Error("APP_DB_PASSWORD must be set and at least 12 characters");
  }
  if (opts.reset) log("Resetting schema public ...");
  await ensureDatabase(opts.adminUrl, opts.appPassword, opts.reset ?? false);
  const sql = postgres(opts.adminUrl, { max: 1, onnotice: () => {} });
  try {
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const applied = new Set((await sql`SELECT name FROM schema_migrations`).map((r) => r.name as string));
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();

    for (const file of files) {
      if (applied.has(file)) continue;
      log(`Applying ${file}`);
      const body = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`INSERT INTO schema_migrations (name) VALUES (${file})`;
      });
    }

    // Grants are re-applied every run so new tables are covered.
    await sql.unsafe(`
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      GRANT USAGE ON SCHEMA public TO ${APP_ROLE};
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${APP_ROLE};
      GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};
      -- Read-only catalogues / platform tables.
      REVOKE INSERT, UPDATE ON permissions, tenants, schema_migrations FROM ${APP_ROLE};
      -- Append-only audit log.
      REVOKE UPDATE ON audit_events FROM ${APP_ROLE};
      -- The change log is written only by the database (SECURITY DEFINER trigger); registration history is append-only.
      DO $g$ BEGIN IF to_regclass('record_changes') IS NOT NULL THEN
        REVOKE INSERT, UPDATE ON record_changes FROM ${APP_ROLE};
        REVOKE UPDATE ON registration_events FROM ${APP_ROLE};
        -- Tables added by later migrations get the change log automatically.
        PERFORM attach_change_log();
      END IF; END $g$;
      -- The super administrator holds every permission, including ones added by later migrations.
      INSERT INTO role_permissions (tenant_id, role_id, permission_code)
      SELECT r.tenant_id, r.id, p.code FROM roles r CROSS JOIN permissions p
       WHERE r.code = 'super_administrator' ON CONFLICT DO NOTHING;
      -- No hard deletes anywhere by default; specific tables get DELETE only when a migration grants it.
      REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM ${APP_ROLE};
      GRANT DELETE ON role_permissions TO ${APP_ROLE};
      -- Draft journal lines are replaced while editing; a trigger refuses it once the journal leaves draft.
      DO $g$ BEGIN IF to_regclass('journal_lines') IS NOT NULL THEN GRANT DELETE ON journal_lines TO ${APP_ROLE}; END IF; END $g$;
      DO $g$ BEGIN IF to_regclass('collection_lines') IS NOT NULL THEN GRANT DELETE ON collection_lines TO ${APP_ROLE}; END IF; END $g$;
      -- A posting mapping can be cleared; it only says where future postings go.
      DO $g$ BEGIN IF to_regclass('posting_mappings') IS NOT NULL THEN GRANT DELETE ON posting_mappings TO ${APP_ROLE}; END IF; END $g$;
      REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${APP_ROLE};
    `);
    log("Migrations complete.");
  } finally {
    await sql.end();
  }
}
