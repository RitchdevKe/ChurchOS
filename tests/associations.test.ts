/**
 * Associations and vehicle leasing: the charge rule, who may do what, scoped queries, and the database
 * rules for associations, association custody and leases (state machine, maker-checker, overlap with
 * trips and other leases, odometer order, money settled before closing, append-only history).
 * Runs as the restricted app role, so row-level security applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { listAssociations, listLeases, leasableVehicles } from "@/lib/fleet/lease-queries";
import { leaseCharge, partyLabel } from "@/lib/fleet/leasing";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let units: Record<string, string>;
let A: Record<string, string>;
let V: Record<string, string>;
let L: Record<string, string>;

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  U = data.tenants.mwangaza.users;
  units = data.tenants.mwangaza.units;
  await withTenant({ tenantId: T }, async (tx) => {
    A = Object.fromEntries((await tx<{ id: string; code: string }[]>`SELECT id, code FROM associations`).map((a) => [a.code, a.id]));
    V = Object.fromEntries((await tx<{ id: string; registration_no: string }[]>`SELECT id, registration_no FROM vehicles`).map((v) => [v.registration_no, v.id]));
    L = Object.fromEntries((await tx<{ id: string; status: string; purpose: string }[]>`SELECT id, status, purpose FROM vehicle_leases`)
      .map((l) => [l.status === "requested" ? "requested" : l.status, l.id]));
  });
});
afterAll(async () => { await closeSql(); });

const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const principal = (u: string) => inT((tx) => loadPrincipal(tx, T, u));
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const at = (days: number, hour = 8) => `${new Date(Date.now() + days * 86400_000 + 3 * 3600_000).toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00+03:00`;
const fails = (re: RegExp | undefined, fn: (tx: Tx) => Promise<unknown>) => expect(inT(fn)).rejects.toThrow(re);

async function request(tx: Tx, o: { vehicle?: string; direction?: string; lessee?: string; start: string; end: string; by?: string; rate?: number }) {
  const [r] = await tx<{ id: string }[]>`
    INSERT INTO vehicle_leases (tenant_id, number, vehicle_id, direction, lessor_kind, lessee_kind, lessee_association_id, org_unit_id, purpose,
                                start_at, end_at, rate_basis, rate_minor, requested_by)
    VALUES (${T}, ${"L-" + Math.random().toString(36).slice(2, 10)}, ${o.vehicle ?? V["KCY 845P"]}, ${o.direction ?? "to_association"}, 'unit',
            'association', ${o.lessee ?? A["CMA-DIO"]}, ${units.dio}, 'Test lease', ${o.start}, ${o.end}, 'per_day', ${String((o.rate ?? 4_500) * 100)},
            ${o.by ?? U.fleet}) RETURNING id`;
  return r.id;
}

// ---------------------------------------------------------------------------
describe("charge rule (pure)", () => {
  const out = new Date("2026-03-01T08:00:00+03:00");
  const h = (hours: number) => new Date(out.getTime() + hours * 3_600_000);
  it("counts a part day as a day, never less than one", () => {
    expect(leaseCharge("per_day", 450_000n, out, h(3), 0)).toMatchObject({ units: 1, chargeMinor: 450_000n });
    expect(leaseCharge("per_day", 450_000n, out, h(24), 0).units).toBe(1);
    expect(leaseCharge("per_day", 450_000n, out, h(26), 0)).toMatchObject({ units: 2, chargeMinor: 900_000n });
  });
  it("charges per km from the readings, per 30-day month, fixed, or nothing", () => {
    expect(leaseCharge("per_km", 6_000n, out, h(30), 180)).toMatchObject({ units: 180, chargeMinor: 1_080_000n });
    expect(leaseCharge("per_month", 5_000_000n, out, h(24 * 31), 0)).toMatchObject({ units: 2, chargeMinor: 10_000_000n });
    expect(leaseCharge("per_month", 5_000_000n, out, h(24 * 30), 0).units).toBe(1);
    expect(leaseCharge("fixed", 400_000n, out, h(100), 999)).toMatchObject({ units: 1, chargeMinor: 400_000n });
    expect(leaseCharge("free", 0n, out, h(100), 999)).toMatchObject({ units: 0, chargeMinor: 0n });
  });
  it("names the parties", () => {
    expect(partyLabel("association", { association: "Diocesan CWA" })).toBe("Diocesan CWA");
    expect(partyLabel("external", { external: "Kangema Choir" })).toBe("Kangema Choir");
    expect(partyLabel("unit", {})).toBe("Unit");
  });
});

describe("who may do what", () => {
  it("fleet officers request and hand over; the Financial Administrator approves", async () => {
    const fleet = await principal(U.fleet), dfa = await principal(U.dfa);
    expect(can(fleet, "fleet.lease.create", { orgUnitId: units.dio })).toBe(true);
    expect(can(fleet, "fleet.lease.post", { orgUnitId: units.dio })).toBe(true);
    expect(can(fleet, "fleet.lease.approve", { orgUnitId: units.dio })).toBe(false);
    expect(can(dfa, "fleet.lease.approve", { orgUnitId: units.dio })).toBe(true);
    expect(can(dfa, "registration.association.view", { orgUnitId: units.stJoseph })).toBe(true);
  });
  it("parish roles act only in their parish", async () => {
    const priest = await principal(U.priestSJ), fleetSJ = await principal(U.fleetSJ), finSJ = await principal(U.finSJ);
    expect(can(priest, "fleet.lease.approve", { orgUnitId: units.stJoseph })).toBe(true);
    expect(can(priest, "fleet.lease.approve", { orgUnitId: units.dio })).toBe(false);
    expect(can(fleetSJ, "fleet.lease.create", { orgUnitId: units.stJoseph })).toBe(true);
    expect(can(fleetSJ, "fleet.lease.create", { orgUnitId: units.dio })).toBe(false);
    expect(can(finSJ, "fleet.lease_receipt.create", { orgUnitId: units.stJoseph })).toBe(true);
    expect(can(finSJ, "fleet.lease.post", { orgUnitId: units.stJoseph })).toBe(false);
  });
});

describe("scoped queries", () => {
  it("diocesan roles see every association; a parish officer sees only the parish's", async () => {
    const all = await inT(async (tx) => listAssociations(tx, await loadPrincipal(tx, T, U.fleet), today));
    expect(all.map((a) => a.code).sort()).toEqual(["CMA-DIO", "CWA-DIO", "PMC-DIO", "YASA-STJ", "YOUTH-STJ"]);
    expect(all.find((a) => a.code === "CWA-DIO")!.vehicles).toBe(1);
    const sj = await inT(async (tx) => listAssociations(tx, await loadPrincipal(tx, T, U.fleetSJ), today));
    expect(sj.map((a) => a.code).sort()).toEqual(["YASA-STJ", "YOUTH-STJ"]);
  });
  it("leases follow the unit answering for the vehicle", async () => {
    const dfa = await inT(async (tx) => listLeases(tx, await loadPrincipal(tx, T, U.dfa)));
    expect(dfa.length).toBeGreaterThanOrEqual(6);
    const owed = dfa.find((l) => l.status === "returned")!;
    expect(owed.amount_due_minor).toBe("1230000"); // 180 km × KES 60 + KES 1,500 cleaning
    expect(owed.received_minor).toBe("500000");
    const sj = await inT(async (tx) => listLeases(tx, await loadPrincipal(tx, T, U.fleetSJ)));
    expect(sj).toHaveLength(0);
  });
  it("lists vehicles that can be leased: held by a unit or an association, not institutions or the unallocated", async () => {
    const vs = await inT(async (tx) => leasableVehicles(tx, await loadPrincipal(tx, T, U.fleet), today));
    const regs = vs.map((v) => v.registration_no);
    expect(regs).toEqual(expect.arrayContaining(["KDA 552Q", "KCZ 390H", "KCY 845P"]));
    expect(regs).not.toContain("KDC 410M"); // school bus
    expect(regs).not.toContain("KDK 118A"); // unallocated
  });
});

describe("database rules for associations", () => {
  it("is registered in the registry", async () => {
    const [r] = await inT((tx) => tx<{ number: string }[]>`SELECT number FROM registrations WHERE kind = 'association' AND record_id = ${A["CWA-DIO"]}`);
    expect(r.number).toMatch(/ASSOC-\d+$/);
  });
  it("level follows the unit; never deleted; code fixed", async () => {
    await fails(/belongs to the Diocese/, (tx) => tx`INSERT INTO associations (tenant_id, code, name, kind, level, org_unit_id)
      VALUES (${T}, 'X-1', 'Wrong', 'cma', 'diocesan', ${units.stJoseph})`);
    await fails(/never deleted|permission denied/, (tx) => tx`DELETE FROM associations WHERE id = ${A["PMC-DIO"]}`);
    await fails(/code is fixed/, (tx) => tx`UPDATE associations SET code = 'PMC-NEW' WHERE id = ${A["PMC-DIO"]}`);
    await fails(/status_note|check/i, (tx) => tx`UPDATE associations SET status = 'dissolved', status_note = NULL WHERE id = ${A["PMC-DIO"]}`);
  });
  it("custody by an association takes its unit; a dissolved one cannot hold a vehicle", async () => {
    const [c] = await inT((tx) => tx<{ org_unit_id: string }[]>`SELECT org_unit_id FROM vehicle_custodians WHERE association_id = ${A["CWA-DIO"]}`);
    expect(c.org_unit_id).toBe(units.dio);
    await fails(/dissolved association/, async (tx) => {
      const [a] = await tx<{ id: string }[]>`INSERT INTO associations (tenant_id, code, name, kind, level, org_unit_id, status, status_note)
        VALUES (${T}, 'GONE-1', 'Gone', 'other', 'parish', ${units.stJoseph}, 'dissolved', 'Test') RETURNING id`;
      await tx`UPDATE vehicle_custodians SET valid_to = ${today} WHERE vehicle_id = ${V["KDK 118A"]} AND valid_to IS NULL`;
      await tx`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, holder_kind, association_id, valid_from, reason)
        VALUES (${T}, ${V["KDK 118A"]}, ${units.dio}, 'association', ${a.id}, ${today}, 'Test')`;
    });
  });
});

describe("database rules for leases", () => {
  it("starts as a request, from the vehicle's holder, in the right direction", async () => {
    await fails(/starts as a request/, (tx) => tx`INSERT INTO vehicle_leases (tenant_id, number, vehicle_id, direction, lessor_kind, lessee_kind,
        lessee_association_id, org_unit_id, purpose, start_at, end_at, rate_basis, rate_minor, requested_by, status)
      VALUES (${T}, 'L-X1', ${V["KCY 845P"]}, 'to_association', 'unit', 'association', ${A["CMA-DIO"]}, ${units.dio}, 'Sneaky', ${at(60)}, ${at(61)},
              'per_day', '100000', ${U.fleet}, 'approved')`);
    await fails(/Only a vehicle held by the Diocese or a parish/, (tx) => request(tx, { vehicle: V["KDA 552Q"], start: at(60), end: at(61) }));
    await fails(/Only a vehicle held by an association/, (tx) => request(tx, { direction: "by_association", start: at(60), end: at(61) }));
    await fails(/unallocated vehicle cannot be leased/, (tx) => request(tx, { vehicle: V["KDK 118A"], start: at(60), end: at(61) }));
    await fails(/institution/, (tx) => request(tx, { vehicle: V["KDC 410M"], start: at(60), end: at(61) }));
    await fails(/vehicle_leases_not_self/, (tx) => request(tx, { vehicle: V["KDA 552Q"], direction: "by_association", lessee: A["CWA-DIO"], start: at(60), end: at(61) }));
  });
  it("fills the lessor and scope from custody", async () => {
    const [l] = await inT(async (tx) => {
      const id = await request(tx, { vehicle: V["KDA 552Q"], direction: "by_association", start: at(70), end: at(71) });
      return tx<{ lessor_kind: string; lessor_association_id: string; org_unit_id: string }[]>`
        SELECT lessor_kind, lessor_association_id, org_unit_id FROM vehicle_leases WHERE id = ${id}`;
    });
    expect(l).toEqual({ lessor_kind: "association", lessor_association_id: A["CWA-DIO"], org_unit_id: units.dio });
  });
  it("enforces maker-checker, frozen terms and the state machine", async () => {
    await fails(/vehicle_leases_maker_checker/, async (tx) => {
      const id = await request(tx, { start: at(80), end: at(81) });
      await tx`UPDATE vehicle_leases SET status = 'approved', decided_by = ${U.fleet}, decided_at = now() WHERE id = ${id}`;
    });
    await fails(/terms are fixed/, async (tx) => {
      const id = await request(tx, { start: at(80), end: at(81) });
      await tx`UPDATE vehicle_leases SET rate_minor = 1 WHERE id = ${id}`;
    });
    await fails(/cannot go from requested to returned/, async (tx) => {
      const id = await request(tx, { start: at(80), end: at(81) });
      await tx`UPDATE vehicle_leases SET status = 'returned' WHERE id = ${id}`;
    });
    await fails(/never deleted|permission denied/, (tx) => tx`DELETE FROM vehicle_leases WHERE id = ${L.closed}`);
    await fails(/closed lease cannot change/, (tx) => tx`UPDATE vehicle_leases SET status = 'returned' WHERE id = ${L.closed}`);
  });
  it("refuses an overlapping lease, and a trip while the vehicle is leased out", async () => {
    await fails(/vehicle_leases_overlap/, async (tx) => {
      const id = await request(tx, { start: at(0, 9), end: at(1, 9) }); // the Noah is out with the CWA
      await tx`UPDATE vehicle_leases SET status = 'approved', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${id}`;
    });
    await fails(/leased out then/, (tx) => tx`INSERT INTO trips (tenant_id, number, vehicle_id, org_unit_id, purpose, destination, depart_at, return_at, requested_by)
      VALUES (${T}, 'T-L1', ${V["KCY 845P"]}, ${units.dio}, 'Test', 'Test', ${at(1, 9)}, ${at(1, 15)}, ${U.fleet})`);
  });
  it("refuses a lease over an approved trip", async () => {
    // A seeded approved trip on a vehicle a unit holds: leasing that vehicle over the trip cannot be approved.
    const [trip] = await inT((tx) => tx<{ vehicle_id: string; depart_at: Date; return_at: Date }[]>`
      SELECT t.vehicle_id, t.depart_at, t.return_at FROM trips t JOIN vehicle_custodians c ON c.vehicle_id = t.vehicle_id AND c.valid_to IS NULL
       WHERE t.status = 'approved' AND c.holder_kind = 'unit' ORDER BY t.depart_at LIMIT 1`);
    expect(trip).toBeDefined();
    await fails(/booked for trip/, async (tx) => {
      const id = await request(tx, { vehicle: trip.vehicle_id, start: trip.depart_at.toISOString(), end: trip.return_at.toISOString() });
      await tx`UPDATE vehicle_leases SET status = 'approved', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${id}`;
    });
  });
  it("checks the handover reading against the vehicle's history", async () => {
    // The Hiace came back from its last lease at 42,480 km.
    await fails(/^Odometer/, (tx) => tx`UPDATE vehicle_leases SET status = 'active', handed_over_at = now(), handover_odometer = 40000 WHERE id = ${L.approved}`);
  });
  it("closes only when the money received equals the amount due", async () => {
    await fails(/closes only when the money received/, (tx) =>
      tx`UPDATE vehicle_leases SET status = 'closed', closed_by = ${U.fleet}, closed_at = now() WHERE id = ${L.returned}`);
    await inT(async (tx) => {
      await tx`INSERT INTO vehicle_lease_receipts (tenant_id, lease_id, kind, amount_minor, received_on, method, reference, created_by)
               VALUES (${T}, ${L.returned}, 'payment', '730000', ${today}, 'mpesa', 'TESTPAY001', ${U.fleet})`;
      await tx`UPDATE vehicle_leases SET status = 'closed', closed_by = ${U.fleet}, closed_at = now() WHERE id = ${L.returned}`;
    });
    const [l] = await inT((tx) => tx<{ status: string }[]>`SELECT status FROM vehicle_leases WHERE id = ${L.returned}`);
    expect(l.status).toBe("closed");
  });
  it("keeps receipts (void only) and history (append only)", async () => {
    await fails(/./, (tx) => tx`DELETE FROM vehicle_lease_receipts WHERE lease_id = ${L.closed}`);
    await fails(/./, (tx) => tx`UPDATE vehicle_lease_receipts SET amount_minor = 1 WHERE lease_id = ${L.closed}`);
    await fails(/./, (tx) => tx`UPDATE vehicle_lease_events SET note = 'x' WHERE lease_id = ${L.closed}`);
    await fails(/./, (tx) => tx`DELETE FROM vehicle_lease_events WHERE lease_id = ${L.closed}`);
  });
});
