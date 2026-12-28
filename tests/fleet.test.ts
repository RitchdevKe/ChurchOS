/**
 * Fleet & Logistics: premium calculation, scope (diocese vs parish),
 * tracking privacy, append-only history, insurance and claim rules.
 * Runs as the restricted app role, so row-level security applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { loadVehicles, todayIn } from "@/lib/fleet/queries";
import { applyBp, expectedPremium, insuranceAdequacy, type InsuranceRateParams } from "@/lib/fleet/premium";
import { coverState, normalisePlate, requiredDocuments } from "@/lib/fleet/catalog";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string, B: string;
let U: Record<string, string>;
const today = todayIn("Africa/Nairobi");

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  B = data.tenants.tumaini.id;
  U = data.tenants.mwangaza.users;
});
afterAll(async () => { await closeSql(); });

const rate: InsuranceRateParams = {
  usage: "private", cover: "comprehensive", rate_bp: 400, fixed_premium_minor: null, minimum_premium_minor: "3750000",
  extensions: { pvt: { rate_bp: 25, min_minor: "250000", fixed_minor: null }, loss_of_use: { rate_bp: 0, min_minor: null, fixed_minor: "300000" } },
  training_levy_bp: 20, pcf_levy_bp: 25, stamp_duty_minor: "4000",
};

describe("expected premium", () => {
  it("rate x latest valuation, extensions, levies on the premium, plus stamp duty", () => {
    const q = expectedPremium(rate, 2_350_000_00n, ["pvt", "loss_of_use"]);
    expect(q.basic).toBe(94_000_00n);                 // 4% of 2,350,000
    expect(q.extensionsTotal).toBe(5_875_00n + 3_000_00n); // PVT 0.25% = 5,875; loss of use fixed 3,000
    const premium = 94_000_00n + 8_875_00n;
    expect(q.trainingLevy).toBe(applyBp(premium, 20));
    expect(q.pcfLevy).toBe(applyBp(premium, 25));
    expect(q.total).toBe(premium + q.trainingLevy + q.pcfLevy + 40_00n);
    expect(q.lines.map((l) => l.code)).toEqual(["basic", "pvt", "loss_of_use", "training_levy", "pcf_levy", "stamp_duty"]);
  });

  it("applies the minimum premium and extension minimums", () => {
    const q = expectedPremium(rate, 500_000_00n, ["pvt"]);
    expect(q.basic).toBe(37_500_00n);   // 4% = 20,000 < minimum 37,500
    expect(q.extensions[0].amount).toBe(2_500_00n); // 0.25% = 1,250 < minimum 2,500
  });

  it("warns instead of guessing when there is no valuation or no extension rate", () => {
    const q = expectedPremium(rate, null, ["windscreen"]);
    expect(q.basic).toBe(0n);
    expect(q.warnings.length).toBe(2);
  });

  it("third party only uses the fixed premium", () => {
    const q = expectedPremium({ ...rate, cover: "tpo", rate_bp: null, fixed_premium_minor: "350000", minimum_premium_minor: null }, null, []);
    expect(q.basic).toBe(3_500_00n);
  });

  it("rounds half-up to the cent", () => {
    expect(applyBp(1n, 5000)).toBe(1n);
    expect(applyBp(3n, 2500)).toBe(1n);
    expect(() => applyBp(100n, 1.5)).toThrow();
  });

  it("flags under- and over-insurance against the latest valuation", () => {
    expect(insuranceAdequacy(2_000_000n, 2_350_000n).state).toBe("under");
    expect(insuranceAdequacy(3_000_000n, 2_350_000n).state).toBe("over");
    expect(insuranceAdequacy(2_300_000n, 2_350_000n).state).toBe("ok");
    expect(insuranceAdequacy(null, 2_350_000n).state).toBe("unknown");
  });
});

describe("helpers", () => {
  it("normalises plates and derives cover state", () => {
    expect(normalisePlate("  kda-123a ")).toBe("KDA123A");
    expect(normalisePlate("kda  123a")).toBe("KDA 123A");
    expect(coverState("2026-12-04", { end_date: "2026-12-20" }, true)).toBe("expiring");
    expect(coverState("2026-12-04", { end_date: "2027-06-20" }, true)).toBe("insured");
    expect(coverState("2026-12-04", null, true)).toBe("expired");
    expect(coverState("2026-12-04", null, false)).toBe("uninsured");
  });

  it("asks for a police abstract except for windscreen claims, and keys for theft", () => {
    expect(requiredDocuments("own_damage", false)).toContain("police_abstract");
    expect(requiredDocuments("windscreen", false)).not.toContain("police_abstract");
    expect(requiredDocuments("theft", false)).toEqual(expect.arrayContaining(["keys", "ntsa_search"]));
  });
});

describe("scope and privacy", () => {
  it("the diocesan fleet officer sees every vehicle; the parish officer only the parish's", async () => {
    const diocesan = await withTenant({ tenantId: T }, async (tx) => loadVehicles(tx, await loadPrincipal(tx, T, U.fleet), today));
    const parish = await withTenant({ tenantId: T }, async (tx) => loadVehicles(tx, await loadPrincipal(tx, T, U.fleetSJ), today));
    expect(diocesan.length).toBe(12); // 9 unit, institution and unallocated vehicles + 3 from associations and leasing
    // St. Joseph covers its outstations too (Kambi's motorcycle) and the bus its school holds.
    expect(parish.map((v) => v.registration_no).sort()).toEqual(["KCZ 115T", "KDC 410M", "KMFA 345C"]);
  });

  it("a parish officer cannot register vehicles, approve rates or accept claim settlements", async () => {
    const p = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.fleetSJ));
    expect(can(p, "fleet.vehicle.create")).toBe(false);
    expect(can(p, "fleet.insurance.approve")).toBe(false);
    expect(can(p, "fleet.claim.approve")).toBe(false);
    expect(can(p, "fleet.claim.create", { orgUnitId: data.tenants.mwangaza.units.stJoseph })).toBe(true);
    expect(can(p, "fleet.claim.create", { orgUnitId: data.tenants.mwangaza.units.holyFamily })).toBe(false);
  });

  it("diocesan read roles see the register but not live locations", async () => {
    const rows = await withTenant({ tenantId: T }, async (tx) => loadVehicles(tx, await loadPrincipal(tx, T, U.bishop), today));
    expect(rows.length).toBe(12);
    expect(rows.every((r) => r.lat === null && r.position_at === null)).toBe(true);
    const p = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.bishop));
    expect(can(p, "fleet.vehicle.create")).toBe(false);
  });

  it("the fleet officer cannot accept settlements (finance does, maker-checker)", async () => {
    const p = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.fleet));
    expect(can(p, "fleet.claim.approve")).toBe(false);
    const dfa = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.dfa));
    expect(can(dfa, "fleet.claim.approve")).toBe(true);
  });

  it("another diocese sees none of these vehicles, positions or claims", async () => {
    const counts = await withTenant({ tenantId: B }, (tx) => tx<{ v: number; p: number; c: number }[]>`
      SELECT (SELECT count(*)::int FROM vehicles) AS v, (SELECT count(*)::int FROM vehicle_positions) AS p,
             (SELECT count(*)::int FROM insurance_claims) AS c`);
    expect(counts[0]).toEqual({ v: 0, p: 0, c: 0 });
  });
});

describe("history is never rewritten", () => {
  const vehicle = async (reg: string) => (await withTenant({ tenantId: T }, (tx) =>
    tx<{ id: string }[]>`SELECT id FROM vehicles WHERE registration_no = ${reg}`))[0].id;

  it("valuations and positions are append-only", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`UPDATE vehicle_valuations SET value_minor = 1`)).rejects.toThrow(/immutable/);
    await expect(withTenant({ tenantId: T }, (tx) => tx`DELETE FROM vehicle_positions`)).rejects.toThrow();
  });

  it("custody cannot overlap and closed custody cannot change", async () => {
    const id = await vehicle("KCX 260B");
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, valid_from, reason)
      VALUES (${T}, ${id}, ${data.tenants.mwangaza.units.stJoseph}, '2024-01-01', 'overlap test')`)).rejects.toThrow();
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE vehicle_custodians SET valid_to = '2024-01-01' WHERE vehicle_id = ${id} AND valid_to IS NOT NULL`)).rejects.toThrow(/immutable/);
  });

  it("two policies cannot be in force for the same days, and terms cannot be edited", async () => {
    const id = await vehicle("KDA 482M");
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO insurance_policies (tenant_id, party_id, vehicle_id, insurer, policy_number, cover_type, usage_class, sum_insured_minor,
                                      basic_premium_minor, start_date, end_date)
      VALUES (${T}, (SELECT party_id FROM insurance_policies LIMIT 1), ${id}, 'Other (demo)', 'X-1', 'comprehensive', 'private', 100, 10, ${today}, (${today}::date + 30))`)).rejects.toThrow(/exclusion|overlap/i);
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE insurance_policies SET basic_premium_minor = 1 WHERE vehicle_id = ${id}`)).rejects.toThrow(/immutable/);
  });

  it("the reporter of a claim cannot accept its settlement (database check)", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE insurance_claims SET status = 'accepted', accepted_by = reported_by, accepted_at = now() WHERE status = 'offer_received'`)).rejects.toThrow();
  });

  it("settled claims are closed for good", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE insurance_claims SET location = 'changed' WHERE status = 'settled'`)).rejects.toThrow(/closed claim/);
  });

  it("an approved premium rate must cite its source", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO policy_rules (tenant_id, kind, code, name, version, params, valid_from, status, created_by, decided_by, decided_at)
      VALUES (${T}, 'insurance_rate', 'psv_comprehensive', 'x', 1, '{}'::jsonb, ${today}, 'approved', ${U.fleet}, ${U.dfa}, now())`)).rejects.toThrow();
  });
});
