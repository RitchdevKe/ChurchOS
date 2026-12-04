/**
 * Assets: scope (diocese vs parish vs institution administrator), owner /
 * sponsor / operator kept apart, immutable valuations and documents, no
 * hard deletes, and kind-specific institution rules.
 * Runs as the restricted app role, so row-level security applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { todayIn } from "@/lib/fleet/queries";
import { loadInstitutions, loadProperties } from "@/lib/assets/queries";
import { annualRent, docState, TENURE_GAP } from "@/lib/assets/catalog";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string, B: string;
let U: Record<string, string>;
let units: Record<string, string>;
const today = todayIn("Africa/Nairobi");

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  B = data.tenants.tumaini.id;
  U = data.tenants.mwangaza.users;
  units = data.tenants.mwangaza.units;
});
afterAll(async () => { await closeSql(); });

const props = (userId: string) => withTenant({ tenantId: T }, async (tx) => loadProperties(tx, await loadPrincipal(tx, T, userId), today));
const insts = (userId: string) => withTenant({ tenantId: T }, async (tx) => loadInstitutions(tx, await loadPrincipal(tx, T, userId), { today }));
const idOf = (table: "properties" | "institutions", code: string) =>
  withTenant({ tenantId: T }, async (tx) => (await tx.unsafe(`SELECT id FROM ${table} WHERE code = $1`, [code]))[0].id as string);

describe("helpers", () => {
  it("document state: expired, due within 60 days, valid, no expiry", () => {
    expect(docState("2026-06-01", "2026-05-31")).toBe("expired");
    expect(docState("2026-06-01", "2026-07-15")).toBe("expiring");
    expect(docState("2026-06-01", "2026-12-31")).toBe("valid");
    expect(docState("2026-06-01", null)).toBe("no_expiry");
  });
  it("annualises rent by frequency", () => {
    expect(annualRent("100", "monthly")).toBe(1200n);
    expect(annualRent(100n, "quarterly")).toBe(400n);
    expect(annualRent("100", "annual")).toBe(100n);
  });
});

describe("scope", () => {
  it("the diocesan asset officer sees every property and institution", async () => {
    expect((await props(U.fleet)).length).toBe(8);
    expect((await insts(U.fleet)).length).toBe(8);
  });

  it("a parish priest sees only properties in the parish and its outstations", async () => {
    const rows = await props(U.priestSJ);
    expect(rows.map((r) => r.code).sort()).toEqual(["PRP-002", "PRP-003", "PRP-005", "PRP-008"]);
    expect(rows.every((r) => [units.stJoseph, units.kambi].includes(r.custodian_org_unit_id))).toBe(true);
  });

  it("an institution administrator sees only works reporting to their unit, and cannot register property", async () => {
    const rows = await insts(U.institutionsSJ);
    expect(rows.map((r) => r.code).sort()).toEqual(["HF-002", "SCH-001"]);
    const p = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.institutionsSJ));
    expect(can(p, "assets.compliance.create", { orgUnitId: units.stJoseph })).toBe(true);
    expect(can(p, "assets.compliance.create", { orgUnitId: units.holyFamily })).toBe(false);
    expect(can(p, "assets.property.create")).toBe(false);
    expect(can(p, "assets.institution.create")).toBe(false);
  });

  it("diocesan view (bishop) does not grant edit rights", async () => {
    const p = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.bishop));
    expect(can(p, "assets.register.view")).toBe(true);
    expect(can(p, "assets.property.create")).toBe(false);
    expect(can(p, "assets.compliance.create")).toBe(false);
  });

  it("another diocese sees none of it, even by id", async () => {
    const id = await idOf("properties", "PRP-001");
    const rows = await withTenant({ tenantId: B }, (tx) => tx`SELECT id FROM properties WHERE id = ${id}`);
    expect(rows).toHaveLength(0);
    const [c] = await withTenant({ tenantId: B }, (tx) => tx<{ n: number }[]>`
      SELECT (SELECT count(*) FROM properties) + (SELECT count(*) FROM institutions) + (SELECT count(*) FROM asset_documents) AS n`);
    expect(Number(c.n)).toBe(0);
  });
});

describe("register figures", () => {
  it("rent receivable counts active leases let out, annualised; terminated leases are excluded", async () => {
    const plaza = (await props(U.fleet)).find((r) => r.code === "PRP-006")!;
    expect(plaza.active_leases).toBe(3);
    expect(BigInt(plaza.annual_rent_minor!)).toBe((85_000n + 60_000n + 210_000n) * 12n * 100n);
  });

  it("latest valuation wins and title gaps are flagged", async () => {
    const rows = await props(U.fleet);
    const plaza = rows.find((r) => r.code === "PRP-006")!;
    expect(BigInt(plaza.value_minor!)).toBe(64_000_000n * 100n);
    expect(rows.filter((r) => TENURE_GAP.has(r.title_status)).map((r) => r.code).sort()).toEqual(["PRP-005", "PRP-007", "PRP-008"]);
  });

  it("owner, sponsor and operator are separate", async () => {
    const school = (await insts(U.fleet)).find((r) => r.code === "SCH-001")!;
    expect(school.owner).toBe("Government of Kenya");
    expect(school.sponsor).not.toBe(school.owner);
    expect(school.operator_name).toBe("Board of Management");
    expect(school.reporting_org_unit_id).toBe(units.stJoseph);
  });
});

describe("history and immutability", () => {
  it("valuations are append-only", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`UPDATE property_valuations SET value_minor = 1`)).rejects.toThrow(/immutable|append/i);
    await expect(withTenant({ tenantId: T }, (tx) => tx`DELETE FROM property_valuations`)).rejects.toThrow();
  });

  it("registers, leases and indicators are never deleted", async () => {
    for (const table of ["properties", "property_leases", "institutions", "institution_indicators"]) {
      await expect(withTenant({ tenantId: T }, (tx) => tx.unsafe(`DELETE FROM ${table}`)), table).rejects.toThrow(/never deleted|permission denied/);
    }
  });

  it("documents are never deleted or edited; superseded_by can be set once", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`DELETE FROM asset_documents`)).rejects.toThrow(/never deleted|permission denied/);
    await expect(withTenant({ tenantId: T }, (tx) => tx`UPDATE asset_documents SET reference_no = 'X'`)).rejects.toThrow(/immutable/);
    // The seeded official search was already replaced once.
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE asset_documents SET superseded_by = id WHERE superseded_by IS NOT NULL`)).rejects.toThrow(/immutable/);
  });

  it("a document belongs to exactly one property or institution", async () => {
    const p = await idOf("properties", "PRP-001");
    const i = await idOf("institutions", "SCH-001");
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO asset_documents (tenant_id, property_id, institution_id, doc_type) VALUES (${T}, ${p}, ${i}, 'title_deed')`)).rejects.toThrow();
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO asset_documents (tenant_id, doc_type) VALUES (${T}, 'title_deed')`)).rejects.toThrow();
  });
});

describe("database rules", () => {
  const unit = () => units.stJoseph;

  it("a leasehold title needs its lease expiry; coordinates must be inside Kenya", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO properties (tenant_id, code, name, use_type, title_status, county, custodian_org_unit_id)
      VALUES (${T}, 'TST-1', 'Test plot', 'vacant', 'leasehold_title', 'Nairobi', ${unit()})`)).rejects.toThrow();
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO properties (tenant_id, code, name, use_type, title_status, county, custodian_org_unit_id, lat, lng)
      VALUES (${T}, 'TST-2', 'Test plot', 'vacant', 'no_documents', 'Nairobi', ${unit()}, 51.5, -0.12)`)).rejects.toThrow();
  });

  it("one title number, one property (case-insensitive)", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO properties (tenant_id, code, name, use_type, title_status, title_number, county, custodian_org_unit_id)
      VALUES (${T}, 'TST-3', 'Duplicate', 'vacant', 'freehold_title', 'loc.demo/mrg/1001', 'Murang''a', ${unit()})`)).rejects.toThrow();
  });

  it("school-only and health-only columns stay with their kind; categories must match the kind", async () => {
    const base = (kind: string, category: string, extra: string) => withTenant({ tenantId: T }, (tx) => tx.unsafe(`
      INSERT INTO institutions (tenant_id, kind, category, code, name, ownership, reporting_org_unit_id, county${extra ? ", " + extra.split("=")[0] : ""})
      VALUES ($1, $2, $3, 'TST-${kind}-${category}', 'Test', 'church_owned', $4, 'Nairobi'${extra ? ", " + extra.split("=")[1] : ""})`,
      [T, kind, category, unit()]));
    await expect(base("school", "primary", "keph_level=2")).rejects.toThrow();
    await expect(base("health", "dispensary", "curriculum='cbc'")).rejects.toThrow();
    await expect(base("school", "dispensary", "")).rejects.toThrow();
  });

  it("indicator periods are a year, term, quarter or month", async () => {
    const i = await idOf("institutions", "SCH-001");
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO institution_indicators (tenant_id, institution_id, period, metric, value) VALUES (${T}, ${i}, '2026-T4', 'enrolment_total', 1)`)).rejects.toThrow();
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO institution_indicators (tenant_id, institution_id, period, metric, value) VALUES (${T}, ${i}, '2026-T1', 'enrolment_total', -5)`)).rejects.toThrow();
  });
});
