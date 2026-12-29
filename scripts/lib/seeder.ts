import postgres from "postgres";
import { hashPassword } from "../../src/lib/auth/password";
import { PERMISSIONS, ROLES } from "../../src/lib/rbac/catalogue";
import { seedAssets } from "./seed-assets";
import { seedAccounting } from "./seed-accounting";
import { seedCollections } from "./seed-collections";
import { seedFleetOps } from "./seed-fleet-ops";
import { seedCustodyHolders } from "./seed-custody";
import { seedWelfare } from "./seed-welfare";
import { seedAssociations } from "./seed-associations";
import { seedPostingMappings } from "./seed-posting";
import { seedBank } from "./seed-bank";
import { seedParties } from "./seed-parties";
import { seedRegistrationRegisters } from "./seed-registration-registers";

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

export async function upsertCatalogue(sql: Sql) {
  for (const p of PERMISSIONS) {
    const [module, resource, action] = p.code.split(".");
    await sql`
      INSERT INTO permissions (code, module, resource, action, description, sensitive)
      VALUES (${p.code}, ${module}, ${resource}, ${action}, ${p.description}, ${!!p.sensitive})
      ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, sensitive = EXCLUDED.sensitive`;
  }
}

export async function seedRoles(sql: Sql, tenantId: string) {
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

/** YYYY-MM-DD, `days` from today (negative = past). */
export const day = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
const kesMinor = (kes: number) => String(kes * 100);

/**
 * Fleet & Logistics demo data (all fictional: plates, insurers, people).
 * Dates are relative to today so the demo always shows one policy expiring
 * soon, one expired, an open claim and a settled one.
 * ASSUMPTION: premium rates and levies are DEMO values, flagged "to verify";
 * a Diocese must enter its insurer's quotation and the current levy notice.
 */
export async function seedFleet(t: Sql, s: {
  T1: string; u1: Record<string, string>; fes: Record<string, string>; trustees: string; smJuridic: string;
  r1: Record<string, string>; users1: Record<string, string>; pBishop: string; pPriestSJ: string;
  user: (tenantId: string, email: string, name: string, personId?: string | null) => Promise<string>;
  person: (tenantId: string, name: string, category: string, title?: string | null) => Promise<string>;
  assign: (tenantId: string, userId: string, roleId: string, scope: { tenant: true } | { unit: string; descendants?: boolean }) => Promise<string>;
}) {
  const { T1, u1, fes, users1 } = s;
  const pFleet = await s.person(T1, "Peter Kamau", "lay");
  const pFleetSJ = await s.person(T1, "Lucy Wairimu", "lay");
  const pPriestHF = await s.person(T1, "Michael Njoroge", "clergy", "Fr.");
  const pCatechist = await s.person(T1, "Joseph Gitau", "lay");
  users1.fleet = await s.user(T1, "fleet@mwangaza.demo", "Peter Kamau", pFleet);
  users1.fleetSJ = await s.user(T1, "fleet.stjoseph@mwangaza.demo", "Lucy Wairimu", pFleetSJ);
  await s.assign(T1, users1.fleet, s.r1.diocesan_fleet_officer, { tenant: true });
  await s.assign(T1, users1.fleetSJ, s.r1.parish_fleet_officer, { unit: u1.stJoseph });

  type Spec = {
    key: string; reg: string; make: string; model: string; body: string; fuel: string; cc: number | null; seats: number; usage: string;
    yom: number; bought: string; price: number; owner: string; fe: string; unit: string; person: string | null; device: string | null;
    status?: string; disposed?: string; valuation?: { on: string; kes: number; valuer: string };
  };
  const specs: Spec[] = [
    { key: "prado", reg: "KDA 482M", make: "Toyota", model: "Land Cruiser Prado", body: "suv", fuel: "diesel", cc: 2800, seats: 7, usage: "private",
      yom: 2019, bought: "2019-06-15", price: 7_800_000, owner: s.trustees, fe: fes.curia, unit: u1.dio, person: s.pBishop, device: "TRK-1001",
      valuation: { on: day(-320), kes: 5_400_000, valuer: "Demo Valuers Ltd" } },
    { key: "hilux", reg: "KCZ 115T", make: "Toyota", model: "Hilux Double Cab", body: "double_cab", fuel: "diesel", cc: 2400, seats: 5, usage: "private",
      yom: 2017, bought: "2017-09-01", price: 4_200_000, owner: s.trustees, fe: fes.stJoseph, unit: u1.stJoseph, person: s.pPriestSJ, device: "TRK-1002",
      valuation: { on: day(-25), kes: 2_350_000, valuer: "Demo Valuers Ltd" } },
    { key: "hiace", reg: "KDE 903Q", make: "Toyota", model: "Hiace", body: "minibus", fuel: "diesel", cc: 2800, seats: 14, usage: "commercial",
      yom: 2021, bought: "2021-02-10", price: 3_900_000, owner: s.trustees, fe: fes.holyFamily, unit: u1.holyFamily, person: pPriestHF, device: "TRK-1003",
      valuation: { on: day(-300), kes: 3_100_000, valuer: "Demo Valuers Ltd" } },
    { key: "pajero", reg: "KCX 260B", make: "Mitsubishi", model: "Pajero", body: "suv", fuel: "diesel", cc: 3200, seats: 7, usage: "private",
      yom: 2016, bought: "2016-11-20", price: 4_600_000, owner: s.smJuridic, fe: fes.stMonica, unit: u1.holyFamily, person: null, device: "TRK-1004",
      valuation: { on: day(-540), kes: 1_650_000, valuer: "Demo Valuers Ltd" } },
    { key: "bike", reg: "KMFA 345C", make: "Honda", model: "XR150L", body: "motorcycle", fuel: "petrol", cc: 150, seats: 2, usage: "private",
      yom: 2022, bought: "2022-04-05", price: 260_000, owner: s.trustees, fe: fes.stJoseph, unit: u1.kambi, person: pCatechist, device: null },
    { key: "xtrail", reg: "KBZ 771H", make: "Nissan", model: "X-Trail", body: "suv", fuel: "petrol", cc: 2000, seats: 5, usage: "private",
      yom: 2012, bought: "2013-01-15", price: 3_100_000, owner: s.trustees, fe: fes.curia, unit: u1.curiaFin, person: null, device: null,
      status: "disposed", disposed: day(-95) },
  ];
  const ids: Record<string, string> = {};
  for (const v of specs) {
    const [row] = await t<{ id: string }[]>`
      INSERT INTO vehicles (tenant_id, registration_no, make, model, body_type, fuel_type, engine_cc, seats, usage_class, year_of_manufacture,
                            purchase_date, purchase_value_minor, supplier, legal_owner_id, financial_entity_id, tracker_device_id, status,
                            disposed_on, chassis_no, created_by, updated_by)
      VALUES (${T1}, ${v.reg}, ${v.make}, ${v.model}, ${v.body}, ${v.fuel}, ${v.cc}, ${v.seats}, ${v.usage}, ${v.yom}, ${v.bought},
              ${kesMinor(v.price)}, 'Demo Motors (fictional)', ${v.owner}, ${v.fe}, ${v.device}, ${v.status ?? "active"}, ${v.disposed ?? null},
              ${"DEMO" + v.reg.replace(/ /g, "") + "X"}, ${users1.fleet}, ${users1.fleet})
      RETURNING id`;
    ids[v.key] = row.id;
    await t`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, person_id, valid_from, reason, created_by)
            VALUES (${T1}, ${row.id}, ${v.unit}, ${v.person}, ${v.bought}, 'Initial registration', ${users1.fleet})`;
    await t`INSERT INTO vehicle_valuations (tenant_id, vehicle_id, valuation_date, value_minor, method, reference, created_by)
            VALUES (${T1}, ${row.id}, ${v.bought}, ${kesMinor(v.price)}, 'purchase_price', 'Purchase price', ${users1.fleet})`;
    if (v.valuation) {
      await t`INSERT INTO vehicle_valuations (tenant_id, vehicle_id, valuation_date, value_minor, method, valuer, reference, created_by)
              VALUES (${T1}, ${row.id}, ${v.valuation.on}, ${kesMinor(v.valuation.kes)}, 'valuer_report', ${v.valuation.valuer},
                      ${"DEMO/VAL/" + v.reg.replace(/ /g, "")}, ${users1.fleet})`;
    }
  }
  // History: the Pajero moved from Holy Family to St. Monica (custody kept separate from legal owner).
  await t`UPDATE vehicle_custodians SET valid_to = ${"2023-07-01"} WHERE vehicle_id = ${ids.pajero}`;
  await t`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, person_id, valid_from, reason, created_by)
          VALUES (${T1}, ${ids.pajero}, ${u1.stMonica}, NULL, '2023-07-01', 'Demo: reassigned to St. Monica as a pool vehicle', ${users1.fleet})`;

  // Policies (fictional insurers). Each total = basic + extensions + levies + stamp duty.
  const policy = async (key: string, o: { insurer: string; no: string; cover: string; usage: string; si: number | null; basic: number; ext: number;
    exts: string[]; start: string; end: string; excess?: number }) => {
    const levies = Math.round((o.basic + o.ext) * 0.0045);
    const [r] = await t<{ id: string }[]>`
      INSERT INTO insurance_policies (tenant_id, vehicle_id, insurer, broker, policy_number, cover_type, usage_class, sum_insured_minor,
                                      basic_premium_minor, extensions_minor, levies_minor, stamp_duty_minor, excess_minor, extensions,
                                      start_date, end_date, certificate_number, premium_due_on, created_by)
      VALUES (${T1}, ${ids[key]}, ${o.insurer}, 'Demo Insurance Brokers', ${o.no}, ${o.cover}, ${o.usage}, ${o.si == null ? null : kesMinor(o.si)},
              ${kesMinor(o.basic)}, ${kesMinor(o.ext)}, ${kesMinor(levies)}, ${kesMinor(40)}, ${o.excess == null ? null : kesMinor(o.excess)}, ${o.exts},
              ${o.start}, ${o.end}, ${"DEMO-C" + o.no.slice(-5)}, ${o.start}, ${users1.fleet})
      RETURNING id`;
    return r.id;
  };
  const umoja = "Umoja General Insurance (demo)", baraka = "Baraka Assurance (demo)";
  const pradoPol = await policy("prado", { insurer: umoja, no: "UGI/MV/2026/04411", cover: "comprehensive", usage: "private", si: 5_400_000,
    basic: 216_000, ext: 16_500, exts: ["pvt", "excess_protector", "loss_of_use"], start: day(-280), end: day(84), excess: 50_000 });
  const hiluxPol = await policy("hilux", { insurer: baraka, no: "BAR/PMV/2025/11872", cover: "comprehensive", usage: "private", si: 2_000_000,
    basic: 80_000, ext: 5_000, exts: ["pvt", "excess_protector"], start: day(-344), end: day(20), excess: 20_000 });
  await policy("hiace", { insurer: umoja, no: "UGI/CV/2025/09022", cover: "comprehensive", usage: "commercial", si: 3_200_000,
    basic: 144_000, ext: 8_000, exts: ["pvt", "excess_protector"], start: day(-375), end: day(-11), excess: 40_000 });
  await policy("pajero", { insurer: baraka, no: "BAR/PMV/2026/02210", cover: "comprehensive", usage: "private", si: 1_800_000,
    basic: 72_000, ext: 4_500, exts: ["pvt"], start: day(-150), end: day(214), excess: 20_000 });
  await policy("bike", { insurer: baraka, no: "BAR/TPO/2026/07719", cover: "tpo", usage: "private", si: null,
    basic: 3_500, ext: 0, exts: [], start: day(-60), end: day(304) });
  // Premium payments: the Bishop's car paid in two parts, the Hilux part paid and overdue.
  const pay = (policyId: string, on: string, kes: number, method: string, reference: string) =>
    t`INSERT INTO insurance_payments (tenant_id, policy_id, paid_on, amount_minor, method, reference, created_by)
      VALUES (${T1}, ${policyId}, ${on}, ${kesMinor(kes)}, ${method}, ${reference}, ${users1.fleet})`;
  await pay(pradoPol, day(-280), 150_000, "bank_transfer", "DEMO-EFT-4411A");
  await pay(pradoPol, day(-220), 60_000, "cheque", "DEMO-CHQ-000118");
  await pay(hiluxPol, day(-340), 50_000, "bank_transfer", "DEMO-EFT-11872");

  // Claims: an open own-damage claim (awaiting a second person to accept the offer) and a settled windscreen claim.
  const claim = async (o: { no: string; key: string; pol: string; type: string; at: string; loc: string; desc: string; status: string; docs: string[];
    estimate: number; assessed?: number; offer?: number; settled?: number; abstract?: string; events: [string | null, string, number | null, string, string][] }) => {
    const accepted = ["accepted", "settled"].includes(o.status);
    const [r] = await t<{ id: string }[]>`
      INSERT INTO insurance_claims (tenant_id, claim_no, vehicle_id, policy_id, incident_type, incident_at, location, description, driver_name,
                                    police_station, police_abstract_no, insurer_claim_ref, estimate_minor, assessed_minor, offer_minor, excess_minor,
                                    settled_minor, documents, status, reported_by, reported_at, accepted_by, accepted_at)
      VALUES (${T1}, ${o.no}, ${ids[o.key]}, ${o.pol}, ${o.type}, ${o.at}, ${o.loc}, ${o.desc}, 'Fr. John Mutua',
              ${o.abstract ? "Murang'a Police Station" : null}, ${o.abstract ?? null}, ${"DEMO-CLM-" + o.no.slice(-4)},
              ${kesMinor(o.estimate)}, ${o.assessed ? kesMinor(o.assessed) : null}, ${o.offer ? kesMinor(o.offer) : null},
              ${o.offer ? kesMinor(20_000) : null}, ${o.settled ? kesMinor(o.settled) : null}, ${o.docs}, ${o.status},
              ${users1.fleetSJ}, ${o.at}, ${accepted ? users1.dfa : null}, ${accepted ? o.at : null})
      RETURNING id`;
    for (const [from, to, amt, note, at] of o.events) {
      const actor = to === "accepted" ? users1.dfa : users1.fleetSJ;
      await t`INSERT INTO claim_events (tenant_id, claim_id, from_status, to_status, amount_minor, note, actor_user_id, occurred_at)
              VALUES (${T1}, ${r.id}, ${from}, ${to}, ${amt == null ? null : kesMinor(amt)}, ${note}, ${actor}, ${at})`;
    }
  };
  const y40 = day(-40).slice(0, 4), y120 = day(-120).slice(0, 4);
  await claim({ no: `CLM-${y40}-${y40 === y120 ? "0002" : "0001"}`, key: "hilux", pol: hiluxPol, type: "own_damage", at: day(-40) + "T09:30:00+03:00",
    loc: "Murang'a-Kenol road, near Makuyu", desc: "Rear-ended at a junction by a matatu. Tailgate and rear bumper damaged; no injuries.",
    status: "offer_received", abstract: "OB 14/2026", estimate: 210_000, assessed: 192_000, offer: 185_000,
    docs: ["claim_form", "police_abstract", "driving_licence", "logbook", "photos", "repair_estimate", "assessor_report"],
    events: [[null, "reported", 210_000, "Reported by the parish fleet officer.", day(-40) + "T12:00:00+03:00"],
             ["reported", "submitted", null, "Claim form and police abstract sent to the insurer.", day(-38) + "T10:00:00+03:00"],
             ["submitted", "assessed", 192_000, "Insurer's assessor inspected the vehicle.", day(-30) + "T15:00:00+03:00"],
             ["assessed", "offer_received", 185_000, "Offer after KES 20,000 excess. Awaiting acceptance by finance.", day(-24) + "T11:00:00+03:00"]] });
  await claim({ no: `CLM-${y120}-0001`, key: "prado", pol: pradoPol, type: "windscreen",
    at: day(-120) + "T07:45:00+03:00", loc: "Thika Superhighway", desc: "Windscreen cracked by a stone from a lorry.",
    status: "settled", estimate: 45_000, offer: 38_000, settled: 38_000, docs: ["claim_form", "driving_licence", "logbook", "photos", "repair_estimate", "discharge_voucher"],
    events: [[null, "reported", 45_000, "Reported.", day(-120) + "T09:00:00+03:00"],
             ["reported", "submitted", null, "Sent to insurer.", day(-119) + "T09:00:00+03:00"],
             ["submitted", "offer_received", 38_000, "Insurer approved replacement at an approved glass centre.", day(-115) + "T09:00:00+03:00"],
             ["offer_received", "accepted", 38_000, "Accepted; discharge voucher signed.", day(-114) + "T09:00:00+03:00"],
             ["accepted", "settled", 38_000, "Paid directly to the glass centre.", day(-108) + "T09:00:00+03:00"]] });

  // Positions: a short trail per tracked vehicle around Murang'a County.
  const trails: [string, [number, number], [number, number], number, boolean][] = [
    ["prado", [-0.7210, 37.1526], [-0.7212, 37.1530], 0, false],      // parked at the Curia, Murang'a town
    ["hilux", [-0.8800, 37.1200], [-0.8090, 37.1310], 3, true],       // driving north towards Kenol
    ["hiace", [-0.7270, 36.9640], [-0.7269, 36.9641], 25, false],     // parked at Kangema
    ["pajero", [-0.6600, 37.2000], [-0.6667, 37.2083], 3 * 24 * 60, false], // silent for 3 days near Sagana
  ];
  for (const [key, from, to, agoMin, moving] of trails) {
    for (let i = 0; i < 10; i++) {
      const f = i / 9;
      const at = new Date(Date.now() - (agoMin + (9 - i) * 4) * 60_000);
      await t`INSERT INTO vehicle_positions (tenant_id, vehicle_id, recorded_at, lat, lng, speed_kph, heading, ignition, source)
              VALUES (${T1}, ${ids[key]}, ${at}, ${(from[0] + (to[0] - from[0]) * f).toFixed(6)}, ${(from[1] + (to[1] - from[1]) * f).toFixed(6)},
                      ${moving ? 45 + (i % 3) * 6 : 0}, ${moving ? 10 : null}, ${moving}, 'seed')`;
    }
  }

  // Premium rates (demo values to verify), drafted by the fleet officer and approved by the DFA.
  const levies = { training_levy_bp: 20, pcf_levy_bp: 25, stamp_duty_minor: kesMinor(40) };
  const ext = { pvt: { rate_bp: 25, min_minor: kesMinor(2_500), fixed_minor: null },
                excess_protector: { rate_bp: 25, min_minor: kesMinor(5_000), fixed_minor: null },
                loss_of_use: { rate_bp: 0, min_minor: null, fixed_minor: kesMinor(3_000) } };
  const fyStart = `${new Date().getFullYear()}-01-01`;
  const rate = (code: string, name: string, params: object) => t`
    INSERT INTO policy_rules (tenant_id, kind, code, name, version, params, valid_from, status, source_reference, notes, created_by, decided_by, decided_at)
    VALUES (${T1}, 'insurance_rate', ${code}, ${name}, 1, ${t.json(params as never)}, ${fyStart}, 'approved',
            'DEMO - replace with the insurer''s quotation and the current IRA levy notice', 'Demo values - to verify', ${users1.fleet}, ${users1.dfa}, now())`;
  await rate("private_comprehensive", "Private · Comprehensive", { usage: "private", cover: "comprehensive", rate_bp: 400, fixed_premium_minor: null,
    minimum_premium_minor: kesMinor(37_500), extensions: ext, ...levies });
  await rate("commercial_comprehensive", "Commercial · Comprehensive", { usage: "commercial", cover: "comprehensive", rate_bp: 450, fixed_premium_minor: null,
    minimum_premium_minor: kesMinor(40_000), extensions: ext, ...levies });
  await rate("private_tpo", "Private · Third party only", { usage: "private", cover: "tpo", rate_bp: null, fixed_premium_minor: kesMinor(3_500),
    minimum_premium_minor: null, extensions: {}, ...levies });

  // Tracking connection: only a reference to the key (env://), never the key.
  await t`INSERT INTO integrations (tenant_id, kind, status, environment, owner_user_id, credential_ref, settings, updated_by)
          VALUES (${T1}, 'vehicle_tracking', 'active', 'sandbox', ${users1.fleet}, 'env://FLEET_TRACKING_KEY',
                  ${t.json({ provider: "Demo tracker (fictional)", expected_interval_minutes: "5", position_retention_days: "180" })}, ${users1.fleet})`;
}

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
      // The account from .env (the diocese's own administrator) also holds every permission.
      if (adminEmail) await assign(T1, users1.admin, r1.super_administrator, { tenant: true });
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

      await seedFleet(t, { T1, u1, fes, trustees: trustees.id, smJuridic: smJuridic.id, r1, users1, pBishop, pPriestSJ, user, person, assign });
      await seedAssets(t, { T1, u1, fes, trustees: trustees.id, smJuridic: smJuridic.id, r1, users1, user, person, assign });
      await seedAccounting(t, { T1, u1, fes, r1, users1, user, person, assign, beforeClosingCuria: async () => {
        await seedPostingMappings(t, { T1, fes, by: users1.accountant });
        await seedWelfare(t, { T1, dio: u1.dio, users1, welfareRoleId: r1.clergy_welfare_officer, user, allowNewPeriods: true });
      } });
      await seedRegistrationRegisters(t, T1);
      await seedCollections(t, { T1, u1, fes, r1, users1, user, person, assign, categoryOwner: users1.dfa });
      await seedFleetOps(t, { T1, u1, users1, person });
      await seedCustodyHolders(t, { T1, u1, users1 });
      await seedAssociations(t, { T1, u1, users1 });

      await seedParties(t, T1);
      await seedBank(t, T1);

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
      await t`INSERT INTO collection_categories (tenant_id, code, name, kind, sort_order, created_by)
              VALUES (${T2}, 'SUN', 'Sunday offertory', 'offertory', 10, ${users2.admin})`;
      await assign(T2, users2.admin, r2.tenant_administrator, { tenant: true });
      await assign(T2, users2.finSP, r2.parish_financial_administrator, { unit: u2.stPaul });
      result.tenants.tumaini = { id: T2, units: u2, fes: { stPaul: feT2.id }, users: users2 };

      // Registry: register everything now (normally done at commit), then make each person's home unit explicit.
      await t`SET CONSTRAINTS ALL IMMEDIATE`;
      await t`UPDATE persons p SET home_org_unit_id = r.owner_org_unit_id
                FROM registrations r WHERE r.kind = 'person' AND r.record_id = p.id AND p.home_org_unit_id IS NULL`;
    });

    log("Seeded demo dioceses: Murang'a and Tumaini (Demo).");
    return result;
  } finally {
    await sql.end();
  }
}
