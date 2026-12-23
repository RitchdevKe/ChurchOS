import "dotenv/config";
import postgres from "postgres";
import { hashPassword } from "../src/lib/auth/password";
import { DEFAULT_DEMO_PASSWORD } from "./lib/seeder";
import { seedWelfare } from "./lib/seed-welfare";
import { seedPostingMappings } from "./lib/seed-posting";

/** Add the Welfare demo data (studies, scholarships, medical cover, expenses) to an EXISTING demo database. */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

async function main() {
  const sql = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const T1 = tenant.id;
    const [has] = await sql`SELECT 1 FROM users WHERE tenant_id = ${T1} AND email = 'welfare@mwangaza.demo'`;
    if (has) { console.log("Welfare demo data already present; nothing to do."); return; }
    const pwHash = await hashPassword(process.env.SEED_DEMO_PASSWORD || DEFAULT_DEMO_PASSWORD);
    await sql.begin(async (tx) => {
      const t = tx as unknown as postgres.Sql;
      const [dio] = await t<{ id: string }[]>`SELECT id FROM org_units WHERE tenant_id = ${T1} AND kind = 'diocese' LIMIT 1`;
      const [role] = await t<{ id: string }[]>`SELECT id FROM roles WHERE tenant_id = ${T1} AND code = 'clergy_welfare_officer'`;
      const users = await t<{ id: string; email: string }[]>`SELECT id, email FROM users WHERE tenant_id = ${T1}`;
      const byEmail = (e: string) => users.find((u) => u.email === e)?.id;
      const users1: Record<string, string> = {
        dfa: byEmail("dfa@mwangaza.demo")!, accountant: byEmail("accountant@mwangaza.demo")!, bishop: byEmail("bishop@mwangaza.demo")!,
      };
      if (!dio || !role || !users1.dfa || !users1.accountant || !users1.bishop) throw new Error("The demo diocese is missing expected records (run db:migrate first).");
      const [curia] = await t<{ id: string }[]>`SELECT f.id
        FROM org_unit_financial_entities m JOIN financial_entities f ON f.tenant_id = m.tenant_id AND f.id = m.financial_entity_id
        WHERE m.tenant_id = ${T1} AND m.org_unit_id = ${dio.id} AND m.valid_to IS NULL`;
      if (!curia) throw new Error("The demo diocese is missing the Curia books.");
      await t`SELECT set_config('app.tenant_id', ${T1}, true)`;
      await seedPostingMappings(t, { T1, fes: { curia: curia.id }, by: users1.accountant });
      await seedWelfare(t, {
        T1, dio: dio.id, users1, welfareRoleId: role.id,
        user: async (tenantId, email, name, personId = null) => {
          const [u] = await t<{ id: string }[]>`INSERT INTO users (tenant_id, person_id, email, display_name, password_hash, status)
            VALUES (${tenantId}, ${personId}, ${email}, ${name}, ${pwHash}, 'active') RETURNING id`;
          return u.id;
        },
      });
      await t`SET CONSTRAINTS ALL IMMEDIATE`;
    });
    console.log("Added Welfare demo data: priests and seminarians in studies, scholarships, medical schemes and cover, and expenses. Sign in as welfare@mwangaza.demo.");
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
