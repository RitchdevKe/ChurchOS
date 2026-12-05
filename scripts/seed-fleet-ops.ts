import "dotenv/config";
import postgres from "postgres";
import { seedFleetOps } from "./lib/seed-fleet-ops";

/**
 * Add the fleet operations demo data (drivers, trips, fuel, servicing,
 * inspections) to an EXISTING demo database without resetting anything else.
 * `npm run db:seed` on a fresh database already includes it.
 */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

async function main() {
  const sql = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const T1 = tenant.id;
    const [has] = await sql`SELECT 1 FROM drivers WHERE tenant_id = ${T1} LIMIT 1`;
    if (has) { console.log("Fleet operations demo data already present; nothing to do."); return; }
    await sql.begin(async (tx) => {
      const t = tx as unknown as postgres.Sql;
      const units = Object.fromEntries((await t<{ code: string; id: string }[]>`SELECT code, id FROM org_units WHERE tenant_id = ${T1}`).map((u) => [u.code, u.id]));
      const u1 = { dio: units["DIO"], stJoseph: units["PAR-SJ"], holyFamily: units["PAR-HF"], kambi: units["OST-SJ1"] };
      const users = await t<{ id: string; email: string }[]>`SELECT id, email FROM users WHERE tenant_id = ${T1}`;
      const byEmail = (e: string) => users.find((u) => u.email === e)?.id;
      const users1: Record<string, string> = {
        fleet: byEmail("fleet@mwangaza.demo")!, fleetSJ: byEmail("fleet.stjoseph@mwangaza.demo")!, priestSJ: byEmail("priest.stjoseph@mwangaza.demo")!,
      };
      if (Object.values(u1).some((v) => !v) || Object.values(users1).some((v) => !v)) throw new Error("The demo diocese is missing expected units or users.");
      await seedFleetOps(t, {
        T1, u1, users1,
        person: async (tenantId, name, category, title = null) => {
          const [p] = await t<{ id: string }[]>`INSERT INTO persons (tenant_id, full_name, category, title) VALUES (${tenantId}, ${name}, ${category}, ${title}) RETURNING id`;
          return p.id;
        },
      });
    });
    console.log("Added fleet operations demo data (log in as fleet.stjoseph@ to log trips, priest.stjoseph@ to approve).");
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
