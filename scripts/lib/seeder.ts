import postgres from "postgres";
import { hashPassword } from "../../src/lib/auth/password";
import { PERMISSIONS, ROLES } from "../../src/lib/rbac/catalogue";

/**
 * Demo seed data. Everything here is FICTIONAL: the dioceses, parishes,
 * people and policies are invented for development and testing.
 *
 * ASSUMPTIONS (to validate with a real Diocese, see blueprint §15):
 *   D-01 hierarchy, D-02 owners/financial entities, D-04 funds, D-08 limits.
 *
 * Demo password for every seeded user (development only). Override with
 * SEED_DEMO_PASSWORD in .env.
 */
export const DEFAULT_DEMO_PASSWORD = "ChurchOS-Demo-2026";

type Sql = postgres.Sql;

async function upsertCatalogue(sql: Sql) {
  for (const p of PERMISSIONS) {
    const [module, resource, action] = p.code.split(".");
    await sql`
      INSERT INTO permissions (code, module, resource, action, description, sensitive)
      VALUES (${p.code}, ${module}, ${resource}, ${action}, ${p.description}, ${!!p.sensitive})
      ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, sensitive = EXCLUDED.sensitive`;
  }
}

async function seedRoles(sql: Sql, tenantId: string) {
  const ids: Record<string, string> = {};
  for (const r of ROLES) {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO roles (tenant_id, code, name, description, requires_mfa, is_system)
      VALUES (${tenantId}, ${r.code}, ${r.name}, ${r.description}, ${r.requiresMfa}, true) RETURNING id`;
    ids[r.code] = row.id;
    for (const perm of new Set(r.permissions)) {
      await sql`INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES (${tenantId}, ${row.id}, ${perm})`;
    }
  }
  return ids;
}

type UnitSpec = { key: string; kind: string; name: string; code: string; parent?: string; from?: string };

export type SeedResult = {
  tenants: Record<string, { id: string; units: Record<string, string>; fes: Record<string, string>; users: Record<string, string> }>;
};

export type AdminAccount = { email: string; password: string; displayName?: string };

export async function seed(adminUrl: string, opts: { password?: string; admin?: AdminAccount; log?: (m: string) => void } = {}): Promise<SeedResult> {
  const log = opts.log ?? (() => {});
  const password = opts.password || DEFAULT_DEMO_PASSWORD;
  const pwHash = await hashPassword(password);
  // Optional real administrator (from .env, never from code) replaces the demo admin.
  const adminEmail = opts.admin?.email.trim().toLowerCase();
  const adminHash = opts.admin ? await hashPassword(opts.admin.password) : null;
  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  const result: SeedResult = { tenants: {} };

  try {
    const existing = await sql`SELECT 1 FROM tenants WHERE short_code = 'mwangaza-demo'`;
    if (existing.length) throw new Error("Demo data already exists. Run `npm run db:reset` to start again.");

    await upsertCatalogue(sql);

    await sql.begin(async (tx) => {
      const t = tx as unknown as Sql;

      async function tenant(shortCode: string, name: string) {
        const [row] = await t<{ id: string }[]>`
          INSERT INTO tenants (name, short_code, jurisdiction) VALUES (${name}, ${shortCode}, 'diocese') RETURNING id`;
        await t`INSERT INTO tenant_settings (tenant_id, labels) VALUES (${row.id}, ${t.json({
          deanery: "Deanery", deanery_plural: "Deaneries", parish: "Parish", parish_plural: "Parishes",
          outstation: "Outstation", outstation_plural: "Outstations",
        })})`;
        await t`INSERT INTO tenant_profiles (tenant_id, display_name) VALUES (${row.id}, ${name})`;
        return row.id;
      }

      async function units(tenantId: string, specs: UnitSpec[]) {
        const ids: Record<string, string> = {};
        for (const s of specs) {
          const [u] = await t<{ id: string }[]>`
            INSERT INTO org_units (tenant_id, kind, name, code) VALUES (${tenantId}, ${s.kind}, ${s.name}, ${s.code}) RETURNING id`;
          ids[s.key] = u.id;
          if (s.parent) {
            await t`INSERT INTO org_unit_relationships (tenant_id, child_id, parent_id, valid_from, reason)
                    VALUES (${tenantId}, ${u.id}, ${ids[s.parent]}, ${s.from ?? "2020-01-01"}, 'Initial registration')`;
          }
        }
        return ids;
      }

      async function user(tenantId: string, email: string, name: string, personId: string | null = null, hashOverride?: string) {
        const [u] = await t<{ id: string }[]>`
          INSERT INTO users (tenant_id, person_id, email, display_name, password_hash, status)
          VALUES (${tenantId}, ${personId}, ${email}, ${name}, ${hashOverride ?? pwHash}, 'active') RETURNING id`;
        return u.id;
      }

      async function person(tenantId: string, name: string, category: string, title: string | null = null) {
        const [p] = await t<{ id: string }[]>`
          INSERT INTO persons (tenant_id, full_name, category, title) VALUES (${tenantId}, ${name}, ${category}, ${title}) RETURNING id`;
        return p.id;
      }

      async function assign(tenantId: string, userId: string, roleId: string, scope:
        { tenant: true } | { unit: string; descendants?: boolean } | { fe: string },
        extra: { limitKes?: number; validTo?: string } = {}) {
        const scopeType = "tenant" in scope ? "tenant" : "unit" in scope ? "org_unit" : "financial_entity";
        const [ra] = await t<{ id: string }[]>`
          INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, scope_org_unit_id, scope_financial_entity_id,
                                        include_descendants, approval_limit_minor, valid_to, reason)
          VALUES (${tenantId}, ${userId}, ${roleId}, ${scopeType},
                  ${"unit" in scope ? scope.unit : null}, ${"fe" in scope ? scope.fe : null},
                  ${"unit" in scope ? scope.descendants ?? true : true},
                  ${extra.limitKes != null ? extra.limitKes * 100 : null}, ${extra.validTo ?? null}, 'Demo seed')
          RETURNING id`;
        return ra.id;
      }

      // ===================== Tenant 1: Diocese of Murang'a =====================
      const T1 = await tenant("mwangaza-demo", "Diocese of Murang'a");
      const u1 = await units(T1, [
        { key: "dio", kind: "diocese", name: "Diocese of Murang'a", code: "DIO" },
        { key: "curiaFin", kind: "department", name: "Curia Finance Office", code: "DEP-FIN", parent: "dio" },
        { key: "central", kind: "deanery", name: "Central Deanery", code: "DEA-C", parent: "dio" },
        { key: "lakeside", kind: "deanery", name: "Lakeside Deanery", code: "DEA-L", parent: "dio" },
        { key: "stJoseph", kind: "parish", name: "St. Joseph Parish", code: "PAR-SJ", parent: "central" },
        { key: "holyFamily", kind: "parish", name: "Holy Family Parish", code: "PAR-HF", parent: "central" },
        { key: "stMonica", kind: "parish", name: "St. Monica Parish", code: "PAR-SM", parent: "lakeside" },
        { key: "kambi", kind: "outstation", name: "Kambi Outstation", code: "OST-SJ1", parent: "stJoseph" },
        { key: "mlimani", kind: "outstation", name: "Mlimani Outstation", code: "OST-SJ2", parent: "stJoseph" },
        { key: "mto", kind: "outstation", name: "Mto Outstation", code: "OST-HF1", parent: "stMonica" },
        { key: "pwani", kind: "outstation", name: "Pwani Outstation", code: "OST-SM1", parent: "stMonica" },
        { key: "stAnne", kind: "scc", name: "St. Anne SCC", code: "SCC-SJ1", parent: "stJoseph" },
      ]);
      // Boundary change: Mto moved from St. Monica to Holy Family on 1 June 2026.
      // Earlier history stays with St. Monica.
      await t`SELECT set_config('app.tenant_id', ${T1}, true)`;
      await t`SELECT transfer_org_unit(${u1.mto}, ${u1.holyFamily}, '2026-06-01', 'Demo: boundary realignment decree DEMO/2026/014')`;

      // Legal owners: NOT inferred from the org chart.
      const [trustees] = await t<{ id: string }[]>`
        INSERT INTO legal_entities (tenant_id, name, kind, registration_ref, notes)
        VALUES (${T1}, 'Registered Trustees of the Diocese of Murang''a (demo)', 'registered_trustees', 'DEMO-RT-001',
                'Demo: civil-law holder of diocesan property') RETURNING id`;
      const [smJuridic] = await t<{ id: string }[]>`
        INSERT INTO legal_entities (tenant_id, name, kind, canonical_ref, notes)
        VALUES (${T1}, 'St. Monica Parish (public juridic person)', 'public_juridic_person', 'Demo decree of erection 1998',
                'Demo: shows a parish that holds its own goods') RETURNING id`;

      const fes: Record<string, string> = {};
      for (const [key, name, code, type, owner, unit] of [
        ["curia", "Diocesan Curia", "FE-CURIA", "diocesan_curia", trustees.id, u1.dio],
        ["stJoseph", "St. Joseph Parish", "FE-SJ", "parish", trustees.id, u1.stJoseph],
        ["holyFamily", "Holy Family Parish", "FE-HF", "parish", trustees.id, u1.holyFamily],
        ["stMonica", "St. Monica Parish", "FE-SM", "parish", smJuridic.id, u1.stMonica],
      ] as const) {
        const [f] = await t<{ id: string }[]>`
          INSERT INTO financial_entities (tenant_id, name, code, entity_type, legal_entity_id, reporting_org_unit_id)
          VALUES (${T1}, ${name}, ${code}, ${type}, ${owner}, ${unit}) RETURNING id`;
        fes[key] = f.id;
      }
      const books: [string, string, string, string | null][] = [
        [u1.dio, fes.curia, "2020-01-01", null], [u1.curiaFin, fes.curia, "2020-01-01", null],
        [u1.central, fes.curia, "2020-01-01", null], [u1.lakeside, fes.curia, "2020-01-01", null],
        [u1.stJoseph, fes.stJoseph, "2020-01-01", null], [u1.kambi, fes.stJoseph, "2020-01-01", null],
        [u1.mlimani, fes.stJoseph, "2020-01-01", null], [u1.holyFamily, fes.holyFamily, "2020-01-01", null],
        [u1.stMonica, fes.stMonica, "2020-01-01", null], [u1.pwani, fes.stMonica, "2020-01-01", null],
        [u1.mto, fes.stMonica, "2020-01-01", "2026-06-01"], [u1.mto, fes.holyFamily, "2026-06-01", null],
      ];
      for (const [unit, fe, from, to] of books) {
        await t`INSERT INTO org_unit_financial_entities (tenant_id, org_unit_id, financial_entity_id, valid_from, valid_to, reason)
                VALUES (${T1}, ${unit}, ${fe}, ${from}, ${to}, 'Demo seed')`;
      }

      // Funds. Restricted/designated funds block general allocation.
      for (const fe of [fes.stJoseph, fes.holyFamily, fes.stMonica]) {
        await t`INSERT INTO funds (tenant_id, financial_entity_id, name, code, restriction, purpose, permitted_uses, allows_general_allocation) VALUES
          (${T1}, ${fe}, 'General Fund', 'GEN', 'unrestricted', 'Ordinary parish operations', NULL, true),
          (${T1}, ${fe}, 'Church Building Fund', 'BLD', 'designated', 'Construction and repair of church buildings', 'Building works approved by the parish finance council', false),
          (${T1}, ${fe}, 'Charity Fund', 'CHA', 'restricted', 'Support to the poor and needy', 'Direct relief to vulnerable households', false)`;
      }
      await t`INSERT INTO funds (tenant_id, financial_entity_id, name, code, restriction, purpose, permitted_uses, allows_general_allocation) VALUES
        (${T1}, ${fes.curia}, 'Diocesan General Fund', 'GEN', 'unrestricted', 'Diocesan operations', NULL, true),
        (${T1}, ${fes.curia}, 'Peter''s Pence', 'PP', 'restricted', 'Forwarded in full to the Holy See', 'Remittance to the Holy See only', false),
        (${T1}, ${fes.curia}, 'Solidarity Fund', 'SOL', 'designated', 'Support for poorer parishes (Canon 1274 §3 common fund, if adopted)', 'Grants approved by the diocesan finance council', false)`;

      // People and governance (fictional names).
      const pBishop = await person(T1, "Joseph Mwangi", "clergy", "Rt. Rev.");
      const pVG = await person(T1, "Peter Otieno", "clergy", "Very Rev. Fr.");
      const pDfa = await person(T1, "Agnes Wanjiru", "lay");
      const pPriestSJ = await person(T1, "John Mutua", "clergy", "Fr.");
      const pAsstSJ = await person(T1, "Samuel Kiprono", "clergy", "Fr.");
      const pFinSJ = await person(T1, "Grace Achieng", "lay");
      const pFinHF = await person(T1, "David Ouma", "lay");
      const pKambi = await person(T1, "Mary Njeri", "lay");
      const pSister = await person(T1, "Esther Wambui", "religious", "Sr.");
      await t`INSERT INTO appointments (tenant_id, person_id, office, org_unit_id, valid_from, appointment_ref) VALUES
        (${T1}, ${pBishop}, 'bishop', ${u1.dio}, '2018-03-19', 'Demo bull of appointment'),
        (${T1}, ${pVG}, 'vicar_general', ${u1.dio}, '2021-01-15', 'Demo decree VG/2021/01'),
        (${T1}, ${pDfa}, 'financial_administrator', ${u1.dio}, '2023-07-01', 'Demo decree FA/2023/07'),
        (${T1}, ${pPriestSJ}, 'parish_priest', ${u1.stJoseph}, '2024-02-01', 'Demo decree PP/2024/02'),
        (${T1}, ${pAsstSJ}, 'assistant_priest', ${u1.stJoseph}, '2025-01-10', NULL)`;
      const [dfc] = await t<{ id: string }[]>`INSERT INTO councils (tenant_id, org_unit_id, kind, name)
        VALUES (${T1}, ${u1.dio}, 'diocesan_finance_council', 'Diocesan Finance Council') RETURNING id`;
      const [pfc] = await t<{ id: string }[]>`INSERT INTO councils (tenant_id, org_unit_id, kind, name)
        VALUES (${T1}, ${u1.stJoseph}, 'parish_finance_council', 'St. Joseph Parish Finance Council') RETURNING id`;
      await t`INSERT INTO council_members (tenant_id, council_id, person_id, member_role, valid_from) VALUES
        (${T1}, ${dfc.id}, ${pBishop}, 'president', '2018-03-19'),
        (${T1}, ${dfc.id}, ${pSister}, 'member', '2023-01-01'),
        (${T1}, ${pfc.id}, ${pPriestSJ}, 'chair', '2024-02-01'),
        (${T1}, ${pfc.id}, ${pFinSJ}, 'secretary', '2024-02-01')`;

      // Users, roles and scopes.
      const r1 = await seedRoles(t, T1);
      const users1: Record<string, string> = {};
      users1.admin = adminEmail && adminHash
        ? await user(T1, adminEmail, opts.admin?.displayName || "Diocesan Administrator", null, adminHash)
        : await user(T1, "admin@mwangaza.demo", "Diocesan System Admin");
      users1.bishop = await user(T1, "bishop@mwangaza.demo", "Rt. Rev. Joseph Mwangi", pBishop);
      users1.dfa = await user(T1, "dfa@mwangaza.demo", "Agnes Wanjiru", pDfa);
      users1.accountant = await user(T1, "accountant@mwangaza.demo", "Diocesan Accountant");
      users1.auditor = await user(T1, "auditor@mwangaza.demo", "External Auditor");
      users1.priestSJ = await user(T1, "priest.stjoseph@mwangaza.demo", "Fr. John Mutua", pPriestSJ);
      users1.asstSJ = await user(T1, "asst.stjoseph@mwangaza.demo", "Fr. Samuel Kiprono", pAsstSJ);
      users1.finSJ = await user(T1, "finance.stjoseph@mwangaza.demo", "Grace Achieng", pFinSJ);
      users1.finHF = await user(T1, "finance.holyfamily@mwangaza.demo", "David Ouma", pFinHF);
      users1.kambi = await user(T1, "kambi@mwangaza.demo", "Mary Njeri", pKambi);

      await assign(T1, users1.admin, r1.tenant_administrator, { tenant: true });
      await assign(T1, users1.bishop, r1.bishop, { tenant: true });
      await assign(T1, users1.dfa, r1.diocesan_financial_administrator, { tenant: true }, { limitKes: 500_000 });
      await assign(T1, users1.accountant, r1.diocesan_accountant, { fe: fes.curia });
      const in90 = new Date(Date.now() + 90 * 86400_000).toISOString();
      await assign(T1, users1.auditor, r1.auditor, { tenant: true }, { validTo: in90 });
      const priestRA = await assign(T1, users1.priestSJ, r1.parish_priest, { unit: u1.stJoseph }, { limitKes: 100_000 });
      await assign(T1, users1.finSJ, r1.parish_financial_administrator, { unit: u1.stJoseph });
      await assign(T1, users1.finHF, r1.parish_financial_administrator, { unit: u1.holyFamily });
      await assign(T1, users1.kambi, r1.outstation_collection_officer, { unit: u1.kambi, descendants: false });

      // The parish priest delegates his authority to the assistant priest for two weeks.
      const now = new Date();
      await t`INSERT INTO delegations (tenant_id, delegator_user_id, delegate_user_id, role_assignment_id, valid_from, valid_to, reason)
              VALUES (${T1}, ${users1.priestSJ}, ${users1.asstSJ}, ${priestRA}, ${now}, ${new Date(now.getTime() + 14 * 86400_000)},
                      'Demo: parish priest on annual retreat')`;

      // Policy rules (Settings > Rules & rates). ASSUMPTION D-08: illustrative
      // thresholds the Diocese must validate. Drafted by the system admin and
      // approved by the DFA (maker-checker). No statutory rates are seeded:
      // they must be entered from the current law, citing their source.
      const fyStart = `${new Date().getFullYear()}-01-01`;
      const decided = new Date();
      const rule = (kind: string, code: string, name: string, params: object) => t`
        INSERT INTO policy_rules (tenant_id, kind, code, name, version, params, valid_from, status, created_by, decided_by, decided_at, notes)
        VALUES (${T1}, ${kind}, ${code}, ${name}, 1, ${t.json(params as never)}, ${fyStart}, 'approved',
                ${users1.admin}, ${users1.dfa}, ${decided}, 'Demo values - to be validated by the Diocese')`;
      await rule("approval_threshold", "expense_request", "Expense requests", { bands: [
        { up_to_minor: "5000000", approver_role: "parish_priest", approvals: 1 },
        { up_to_minor: "50000000", approver_role: "diocesan_financial_administrator", approvals: 1 },
        { up_to_minor: null, approver_role: "bishop", approvals: 2 },
      ] });
      await rule("approval_threshold", "remittance", "Remittance payments", { bands: [
        { up_to_minor: "10000000", approver_role: "parish_priest", approvals: 1 },
        { up_to_minor: null, approver_role: "diocesan_financial_administrator", approvals: 2 },
      ] });
      await rule("numbering", "collection_batch", "Collection batches", { prefix: "COL", padding: 5, reset: "yearly", include_unit_code: true });
      await rule("numbering", "receipt", "Receipts", { prefix: "RCT", padding: 6, reset: "yearly", include_unit_code: true });
      await rule("numbering", "journal", "Journals", { prefix: "JNL", padding: 5, reset: "yearly", include_unit_code: false });

      result.tenants.mwangaza = { id: T1, units: u1, fes, users: users1 };

      // ===================== Tenant 2: Diocese of Tumaini (demo) =====================
      const T2 = await tenant("tumaini-demo", "Diocese of Tumaini (Demo)");
      const u2 = await units(T2, [
        { key: "dio", kind: "diocese", name: "Diocese of Tumaini", code: "DIO" },
        { key: "stPaul", kind: "parish", name: "St. Paul Parish", code: "PAR-SP", parent: "dio" },
        { key: "kilima", kind: "outstation", name: "Kilima Outstation", code: "OST-SP1", parent: "stPaul" },
      ]);
      const [feT2] = await t<{ id: string }[]>`
        INSERT INTO financial_entities (tenant_id, name, code, entity_type, reporting_org_unit_id)
        VALUES (${T2}, 'St. Paul Parish', 'FE-SP', 'parish', ${u2.stPaul}) RETURNING id`;
      await t`INSERT INTO funds (tenant_id, financial_entity_id, name, code, restriction, purpose, allows_general_allocation)
              VALUES (${T2}, ${feT2.id}, 'General Fund', 'GEN', 'unrestricted', 'Ordinary parish operations', true)`;
      const r2 = await seedRoles(t, T2);
      const users2: Record<string, string> = {};
      users2.admin = await user(T2, "admin@tumaini.demo", "Tumaini System Admin");
      users2.finSP = await user(T2, "finance.stpaul@tumaini.demo", "Ann Chebet");
      await assign(T2, users2.admin, r2.tenant_administrator, { tenant: true });
      await assign(T2, users2.finSP, r2.parish_financial_administrator, { unit: u2.stPaul });
      result.tenants.tumaini = { id: T2, units: u2, fes: { stPaul: feT2.id }, users: users2 };
    });

    log("Seeded demo dioceses: Murang'a and Tumaini (Demo).");
    return result;
  } finally {
    await sql.end();
  }
}
