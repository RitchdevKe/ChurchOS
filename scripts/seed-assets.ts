import "dotenv/config";
import postgres from "postgres";
import { hashPassword } from "../src/lib/auth/password";
import { DEFAULT_DEMO_PASSWORD } from "./lib/seeder";
import { seedAssets } from "./lib/seed-assets";

/**
 * Add the Assets demo data (properties, schools, health facilities, other
 * institutions) to an EXISTING demo database without resetting anything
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
    const [has] = await sql`SELECT 1 FROM properties WHERE tenant_id = ${T1} LIMIT 1`;
    if (has) { console.log("Assets demo data already present; nothing to do."); return; }
    const pwHash = await hashPassword(process.env.SEED_DEMO_PASSWORD || DEFAULT_DEMO_PASSWORD);

    await sql.begin(async (tx) => {
      const t = tx as unknown as postgres.Sql;
      const ids = async (rows: { code: string; id: string }[], want: Record<string, string>) => {
        const out: Record<string, string> = {};
        for (const [k, code] of Object.entries(want)) {
          const r = rows.find((x) => x.code === code);
          if (!r) throw new Error(`Missing record ${code}`);
          out[k] = r.id;
        }
        return out;
      };
      const u1 = await ids(await t`SELECT code, id FROM org_units WHERE tenant_id = ${T1}`,
        { dio: "DIO", curiaFin: "DEP-FIN", stJoseph: "PAR-SJ", holyFamily: "PAR-HF", stMonica: "PAR-SM", kambi: "OST-SJ1" });
      const fes = await ids(await t`SELECT code, id FROM financial_entities WHERE tenant_id = ${T1}`,
        { curia: "FE-CURIA", stJoseph: "FE-SJ", holyFamily: "FE-HF", stMonica: "FE-SM" });
      const [trustees] = await t<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${T1} AND kind = 'registered_trustees' LIMIT 1`;
      const [smJuridic] = await t<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${T1} AND kind = 'public_juridic_person' LIMIT 1`;
      const r1 = Object.fromEntries((await t<{ code: string; id: string }[]>`SELECT code, id FROM roles WHERE tenant_id = ${T1}`).map((r) => [r.code, r.id]));
      const [fleet] = await t<{ id: string }[]>`SELECT id FROM users WHERE tenant_id = ${T1} AND email = 'fleet@mwangaza.demo'`;
      if (!trustees || !smJuridic) throw new Error("The demo diocese is missing its legal owners.");

      await seedAssets(t, {
        T1, u1, fes, trustees: trustees.id, smJuridic: smJuridic.id, r1, users1: fleet ? { fleet: fleet.id } : {},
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
    console.log("Added Assets demo data to the Diocese of Murang'a.");
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
