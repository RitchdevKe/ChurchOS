import "dotenv/config";
import postgres from "postgres";
import { seedPostingMappings } from "./lib/seed-posting";

/** Add the welfare and leasing posting mappings (and any new template accounts) to an EXISTING demo database. */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

async function main() {
  const sql = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const T1 = tenant.id;
    await sql.begin(async (tx) => {
      const t = tx as unknown as postgres.Sql;
      const fe = Object.fromEntries((await t<{ code: string; id: string }[]>`SELECT code, id FROM financial_entities WHERE tenant_id = ${T1}`).map((f) => [f.code, f.id]));
      const [acc] = await t<{ id: string }[]>`SELECT id FROM users WHERE tenant_id = ${T1} AND email = 'accountant@mwangaza.demo'`;
      if (!acc || !fe["FE-CURIA"]) throw new Error("The demo diocese is missing expected records.");
      await seedPostingMappings(t, { T1, fes: { curia: fe["FE-CURIA"], stJoseph: fe["FE-SJ"] }, by: acc.id });
    });
    console.log("Added posting mappings for welfare payments and lease income (Curia and St. Joseph books). Existing mappings were kept.");
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
