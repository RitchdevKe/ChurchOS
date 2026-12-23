import "dotenv/config";
import postgres from "postgres";
import { hashPassword } from "../src/lib/auth/password";
import { DEFAULT_DEMO_PASSWORD } from "./lib/seeder";
import { seedCollections } from "./lib/seed-collections";

/**
 * Add the Collections demo data (categories, St. Joseph posting mappings,
 * batches at every stage and a parish collection officer) to an EXISTING demo database without resetting anything
 * else. `npm run db:seed` on a fresh database already includes it.
 */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

async function main() {
  const sql = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  try {
    const [tenant] = await sql<{ id: string }[]>`SELECT id FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (!tenant) throw new Error("The Murang'a demo diocese does not exist. Run `npm run db:seed` first.");
    const T1 = tenant.id;
    const [has] = await sql`SELECT 1 FROM collection_categories WHERE tenant_id = ${T1} LIMIT 1`;
    if (has) { console.log("Collections demo data already present; nothing to do."); return; }
    const pwHash = await hashPassword(process.env.SEED_DEMO_PASSWORD || DEFAULT_DEMO_PASSWORD);

    await sql.begin(async (tx) => {
      const t = tx as unknown as postgres.Sql;
      const pick = (rows: { code: string; id: string }[], want: Record<string, string>) => {
        const out: Record<string, string> = {};
        for (const [k, code] of Object.entries(want)) {
          const r = rows.find((x) => x.code === code);
          if (!r) throw new Error(`Missing record ${code}`);
          out[k] = r.id;
        }
        return out;
      };
      const u1 = pick(await t`SELECT code, id FROM org_units WHERE tenant_id = ${T1}`, { dio: "DIO", stJoseph: "PAR-SJ", kambi: "OST-SJ1", mlimani: "OST-SJ2" });
      const fes = pick(await t`SELECT code, id FROM financial_entities WHERE tenant_id = ${T1}`, { curia: "FE-CURIA", stJoseph: "FE-SJ" });
      const r1 = Object.fromEntries((await t<{ code: string; id: string }[]>`SELECT code, id FROM roles WHERE tenant_id = ${T1}`).map((r) => [r.code, r.id]));
      const users = await t<{ email: string; id: string }[]>`SELECT email, id FROM users WHERE tenant_id = ${T1}`;
      const byEmail = (e: string) => {
        const u = users.find((x) => x.email === e);
        if (!u) throw new Error(`Missing demo user ${e}`);
        return u.id;
      };
      const users1: Record<string, string> = {
        kambi: byEmail("kambi@mwangaza.demo"), finSJ: byEmail("finance.stjoseph@mwangaza.demo"),
      };

      await seedCollections(t, {
        T1, u1, fes, r1, users1, categoryOwner: byEmail("dfa@mwangaza.demo"),
        user: async (tenantId, email, name, personId = null) => {
          const [u] = await t<{ id: string }[]>`INSERT INTO users (tenant_id, person_id, email, display_name, password_hash, status)
            VALUES (${tenantId}, ${personId}, ${email}, ${name}, ${pwHash}, 'active') RETURNING id`;
          return u.id;
        },
        person: async (tenantId, name, category, title = null) => {
          const [p] = await t<{ id: string }[]>`INSERT INTO persons (tenant_id, full_name, category, title) VALUES (${tenantId}, ${name}, ${category}, ${title}) RETURNING id`;
          return p.id;
        },
        assign: async (tenantId, userId, roleId, scope) => {
          const unit = "unit" in scope ? scope.unit : null;
          const [ra] = await t<{ id: string }[]>`
            INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, scope_org_unit_id, include_descendants, reason)
            VALUES (${tenantId}, ${userId}, ${roleId}, ${unit ? "org_unit" : "tenant"}, ${unit}, true, 'Demo seed') RETURNING id`;
          return ra.id;
        },
      });
    });
    console.log("Added Collections demo data (log in as kambi@ or finance.stjoseph@mwangaza.demo).");
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
