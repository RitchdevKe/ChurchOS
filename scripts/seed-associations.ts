import "dotenv/config";
import postgres from "postgres";
import { seedAssociations } from "./lib/seed-associations";

/** Add the associations and vehicle leasing demo data to an EXISTING demo database. */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

async function main() {
  const sql = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const T1 = tenant.id;
    const [has] = await sql`SELECT 1 FROM associations WHERE tenant_id = ${T1} AND code = 'CWA-DIO'`;
    if (has) { console.log("Associations demo data already present; nothing to do."); return; }
    await sql.begin(async (tx) => {
      const t = tx as unknown as postgres.Sql;
      const units = Object.fromEntries((await t<{ code: string; id: string }[]>`SELECT code, id FROM org_units WHERE tenant_id = ${T1}`).map((u) => [u.code, u.id]));
      const users = await t<{ id: string; email: string }[]>`SELECT id, email FROM users WHERE tenant_id = ${T1}`;
      const byEmail = (e: string) => users.find((u) => u.email === e)?.id;
      const users1 = { fleet: byEmail("fleet@mwangaza.demo")!, dfa: byEmail("dfa@mwangaza.demo")! };
      if (!users1.fleet || !users1.dfa || !units["DIO"] || !units["PAR-SJ"]) throw new Error("The demo diocese is missing expected records (run db:migrate first).");
      await seedAssociations(t, { T1, u1: { dio: units["DIO"], stJoseph: units["PAR-SJ"] }, users1 });
      await t`SET CONSTRAINTS ALL IMMEDIATE`;
    });
    console.log("Added associations demo data: diocesan CWA and CMA with their vehicles, St. Joseph YASA and Youth, and leases in every state.");
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
