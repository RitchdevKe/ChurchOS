import "dotenv/config";
import postgres from "postgres";
import { seedClergy } from "./lib/seed-clergy";

/** Add clergy statuses, allowances and the Priest login role to an EXISTING demo database. */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

async function main() {
  const sql = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const [has] = await sql`SELECT 1 FROM clergy_allowances WHERE tenant_id = ${tenant.id} LIMIT 1`;
    if (has) { console.log("Clergy demo data already present; nothing to do."); return; }
    await sql.begin((tx) => seedClergy(tx as unknown as postgres.Sql, { T1: tenant.id }));
    console.log("Added clergy statuses and allowances, and the Priest role for asst.stjoseph@mwangaza.demo.");
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
