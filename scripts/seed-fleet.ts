import "dotenv/config";
import postgres from "postgres";
import { hashPassword } from "../src/lib/auth/password";
import { DEFAULT_DEMO_PASSWORD, seedFleet } from "./lib/seeder";

/**
 * Add the Fleet & Logistics demo data to an EXISTING demo database (one
 * seeded before the fleet module existed), without resetting anything else.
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
    const [has] = await sql`SELECT 1 FROM vehicles WHERE tenant_id = ${T1} LIMIT 1`;
    if (has) { console.log("Fleet demo data already present; nothing to do."); return; }
    const pwHash = await hashPassword(process.env.SEED_DEMO_PASSWORD || DEFAULT_DEMO_PASSWORD);

    await sql.begin(async (tx) => {
      const t = tx as unknown as postgres.Sql;
      const byCode = async (table: "org_units" | "financial_entities", codes: Record<string, string>) => {
        const out: Record<string, string> = {};
        for (const [k, code] of Object.entries(codes)) {
          const [r] = table === "org_units"
            ? await t<{ id: string }[]>`SELECT id FROM org_units WHERE tenant_id = ${T1} AND code = ${code}`
            : await t<{ id: string }[]>`SELECT id FROM financial_entities WHERE tenant_id = ${T1} AND code = ${code}`;
          if (!r) throw new Error(`Missing ${table} ${code}`);
          out[k] = r.id;
        }
        return out;
      };
      const u1 = await byCode("org_units", { dio: "DIO", curiaFin: "DEP-FIN", stJoseph: "PAR-SJ", holyFamily: "PAR-HF", stMonica: "PAR-SM", kambi: "OST-SJ1" });
      const fes = await byCode("financial_entities", { curia: "FE-CURIA", stJoseph: "FE-SJ", holyFamily: "FE-HF", stMonica: "FE-SM" });
      const [trustees] = await t<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${T1} AND kind = 'registered_trustees' LIMIT 1`;
      const [smJuridic] = await t<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${T1} AND kind = 'public_juridic_person' LIMIT 1`;
      const r1 = Object.fromEntries((await t<{ code: string; id: string }[]>`SELECT code, id FROM roles WHERE tenant_id = ${T1}`).map((r) => [r.code, r.id]));
      const users = await t<{ id: string; email: string }[]>`SELECT id, email FROM users WHERE tenant_id = ${T1}`;
      const byEmail = (e: string) => users.find((u) => u.email === e)?.id;
      const users1: Record<string, string> = { dfa: byEmail("dfa@mwangaza.demo")! };
      const [pBishop] = await t<{ id: string }[]>`SELECT person_id AS id FROM appointments WHERE tenant_id = ${T1} AND office = 'bishop' LIMIT 1`;
      const [pPriestSJ] = await t<{ id: string }[]>`SELECT person_id AS id FROM appointments WHERE tenant_id = ${T1} AND office = 'parish_priest' LIMIT 1`;
      if (!trustees || !smJuridic || !users1.dfa || !pBishop || !pPriestSJ) throw new Error("The demo diocese is missing expected records.");

      await seedFleet(t, {
        T1, u1, fes, trustees: trustees.id, smJuridic: smJuridic.id, r1, users1, pBishop: pBishop.id, pPriestSJ: pPriestSJ.id,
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
    console.log("Added Fleet & Logistics demo data to the Diocese of Murang'a.");
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
