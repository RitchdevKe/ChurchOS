import "dotenv/config";
import postgres from "postgres";
import { seedParties } from "./lib/seed-parties";

/** Register and link the outside organisations named in an EXISTING demo diocese. Never touches a real one. */
async function main() {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");
  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const n = await sql.begin((tx) => seedParties(tx as unknown as postgres.Sql, tenant.id));
    console.log(`Linked ${n} demo records to registered organisations.`);
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
