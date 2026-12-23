import "dotenv/config";
import postgres from "postgres";
import { seedDepartments } from "./lib/seed-departments";
import { DEFAULT_DEMO_PASSWORD } from "./lib/seeder";

/** Add the department demo users and pool car to an EXISTING demo database. */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

async function main() {
  const sql = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const T1 = tenant.id;
    const [has] = await sql`SELECT 1 FROM users WHERE tenant_id = ${T1} AND email = 'hod.finance@mwangaza.demo'`;
    if (has) { console.log("Department demo data already present; nothing to do."); return; }
    const [x] = await sql<{ finance: string; trustees: string; curia: string; fleet: string }[]>`
      SELECT (SELECT id FROM org_units WHERE tenant_id = ${T1} AND code = 'DEP-FIN') AS finance,
             (SELECT id FROM legal_entities WHERE tenant_id = ${T1} AND kind = 'registered_trustees' LIMIT 1) AS trustees,
             (SELECT id FROM financial_entities WHERE tenant_id = ${T1} AND code = 'FE-CURIA') AS curia,
             (SELECT id FROM users WHERE tenant_id = ${T1} AND email = 'fleet@mwangaza.demo') AS fleet`;
    await sql.begin((tx) => seedDepartments(tx as unknown as postgres.Sql, { T1, ...x, password: process.env.SEED_DEMO_PASSWORD || DEFAULT_DEMO_PASSWORD }));
    console.log("Added a head of department, an initiator and a pool car to the Curia Finance Office.");
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
