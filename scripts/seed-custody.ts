import "dotenv/config";
import postgres from "postgres";
import { seedCustodyHolders } from "./lib/seed-custody";

/** Add the custody demo data (school bus, unallocated cars) to an EXISTING demo database. */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

async function main() {
  const sql = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const T1 = tenant.id;
    const [has] = await sql`SELECT 1 FROM vehicles WHERE tenant_id = ${T1} AND registration_no = 'KDC 410M'`;
    if (has) { console.log("Custody demo data already present; nothing to do."); return; }
    await sql.begin(async (tx) => {
      const t = tx as unknown as postgres.Sql;
      const units = Object.fromEntries((await t<{ code: string; id: string }[]>`SELECT code, id FROM org_units WHERE tenant_id = ${T1}`).map((u) => [u.code, u.id]));
      const [fleet] = await t<{ id: string }[]>`SELECT id FROM users WHERE tenant_id = ${T1} AND email = 'fleet@mwangaza.demo'`;
      await seedCustodyHolders(t, { T1, u1: { dio: units["DIO"], stJoseph: units["PAR-SJ"] }, users1: { fleet: fleet.id } });
    });
    console.log("Added custody demo data: a school bus held by St. Joseph Comprehensive School and two unallocated cars.");
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
