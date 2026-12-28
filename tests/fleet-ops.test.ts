/**
 * Fleet operations: licence classes, consumption, service due, and the
 * database rules for trips (state machine, maker-checker, double booking,
 * licence validity), odometer order and void-only records. Runs as the
 * restricted app role, so row-level security applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { listDrivers, listTrips, odometers } from "@/lib/fleet/ops-queries";
import { loadVehicles } from "@/lib/fleet/queries";
import { classesFor, consumption, expiryState, licenceCovers, localToIso, serviceDue, addMonths } from "@/lib/fleet/ops";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let units: Record<string, string>;
let V: Record<string, string>;
let D: Record<string, string>;

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  U = data.tenants.mwangaza.users;
  units = data.tenants.mwangaza.units;
  await withTenant({ tenantId: T }, async (tx) => {
    V = Object.fromEntries((await tx<{ id: string; registration_no: string }[]>`SELECT id, registration_no FROM vehicles`).map((v) => [v.registration_no, v.id]));
    D = Object.fromEntries((await tx<{ id: string; name: string }[]>`SELECT d.id, p.full_name AS name FROM drivers d JOIN persons p ON p.id = d.person_id`).map((d) => [d.name, d.id]));
  });
});
afterAll(async () => { await closeSql(); });

const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const principal = (u: string) => inT((tx) => loadPrincipal(tx, T, u));
const day = (n: number, hh = "09") => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10) + `T${hh}:00:00+03:00`;

/** A requested trip for the Hilux (St. Joseph). */
async function request(tx: Tx, o: { out: string; back: string; driver?: string; by?: string; vehicle?: string }) {
  const [r] = await tx<{ id: string }[]>`
    INSERT INTO trips (tenant_id, number, vehicle_id, driver_id, org_unit_id, purpose, destination, depart_at, return_at, requested_by)
    VALUES (${T}, ${"T-" + Math.random().toString(36).slice(2, 10)}, ${o.vehicle ?? V["KCZ 115T"]}, ${o.driver ?? D["Samuel Mwangi"]}, ${units.stJoseph},
            'Test trip', 'Test', ${o.out}, ${o.back}, ${o.by ?? U.fleetSJ}) RETURNING id`;
  return r.id;
}
const hodApprove = (tx: Tx, id: string, by = U.priestSJ) =>
  tx`UPDATE trips SET status = 'hod_approved', hod_decided_by = ${by}, hod_decided_at = now() WHERE id = ${id}`;
const finalApprove = (tx: Tx, id: string, by = U.fleet) =>
  tx`UPDATE trips SET status = 'approved', decided_by = ${by}, decided_at = now() WHERE id = ${id}`;
const approve = async (tx: Tx, id: string) => { await hodApprove(tx, id); await finalApprove(tx, id); };

// ---------------------------------------------------------------------------
describe("rules (pure)", () => {
  it("licence classes by vehicle", () => {
    expect(classesFor("motorcycle", 2)).toEqual(["A1", "A2", "A3"]);
    expect(classesFor("double_cab", 5)).toEqual(["B"]);
    expect(classesFor("minibus", 14)).toEqual(["D1", "D2", "D3"]);
    expect(classesFor("bus", 51)).toEqual(["D3"]);
    expect(licenceCovers(["B"], "minibus", 14)).toBe(false);
    expect(licenceCovers(["B", "D1"], "minibus", 14)).toBe(true);
    expect(licenceCovers(["A2"], "motorcycle", 2)).toBe(true);
  });
  it("km per litre between full fills, partial fills counted, outliers flagged", () => {
    const f = (id: string, odo: number, l: number, full = true, d = 0) => ({ id, at: new Date(2026, 0, 1 + d), odometer: odo, litres: l, fullTank: full });
    const c = consumption([f("a", 1000, 50, true, 0), f("b", 1500, 20, false, 1), f("c", 2000, 30, true, 2), f("d", 2500, 50, true, 3),
      f("e", 3000, 50, true, 4), f("x", 3200, 100, true, 5)]);
    expect(c.perFill.get("c")).toBe(20); // 1000 km on 20 + 30 litres
    expect(c.perFill.get("d")).toBe(10);
    expect(c.unusual.has("x")).toBe(true); // 200 km on 100 litres
    expect(c.perFill.has("b")).toBe(false);
  });
  it("service due by km or date, whichever comes first", () => {
    const last = { date: "2026-06-01", odometer: 10_000, nextDueDate: null, nextDueKm: null };
    expect(serviceDue({ today: "2026-07-01", odometer: 12_000, intervalKm: 5000, intervalMonths: 6, last }).state).toBe("ok");
    expect(serviceDue({ today: "2026-07-01", odometer: 14_500, intervalKm: 5000, intervalMonths: 6, last }).state).toBe("soon");
    expect(serviceDue({ today: "2026-12-02", odometer: 11_000, intervalKm: 5000, intervalMonths: 6, last }).state).toBe("overdue");
    expect(serviceDue({ today: "2026-07-01", odometer: 11_000, intervalKm: null, intervalMonths: null, last: null }).state).toBe("unknown");
    expect(addMonths("2026-08-31", 6)).toBe("2027-02-28");
  });
  it("expiry and local times", () => {
    expect(expiryState("2026-12-01", "2026-12-20")).toBe("expiring");
    expect(expiryState("2026-12-01", "2026-11-30")).toBe("expired");
    expect(expiryState("2026-12-01", null)).toBe("missing");
    expect(localToIso("2026-12-05T08:30", "Africa/Nairobi")).toBe("2026-12-05T05:30:00.000Z");
  });
});

describe("scope and authority", () => {
  it("the parish priest approves first, the transport office last; the Diocese sees without acting", async () => {
    const officer = await principal(U.fleetSJ), priest = await principal(U.priestSJ), dfa = await principal(U.dfa);
    expect(can(officer, "fleet.trip.post", { orgUnitId: units.stJoseph })).toBe(true);
    expect(can(officer, "fleet.trip.verify", { orgUnitId: units.stJoseph })).toBe(false);
    expect(can(officer, "fleet.trip.approve", { orgUnitId: units.stJoseph })).toBe(true);
    expect(can(priest, "fleet.trip.verify", { orgUnitId: units.kambi })).toBe(true);
    expect(can(priest, "fleet.trip.verify", { orgUnitId: units.holyFamily })).toBe(false);
    expect(can(priest, "fleet.trip.approve", { orgUnitId: units.stJoseph })).toBe(false);
    expect(can(dfa, "fleet.trip.verify", { orgUnitId: units.stJoseph })).toBe(false);
    expect(can(dfa, "fleet.trip.view", { orgUnitId: units.stJoseph })).toBe(true);
    expect(can(dfa, "fleet.trip.approve", { orgUnitId: units.stJoseph })).toBe(false);
    expect(can(dfa, "fleet.fuel.create", { orgUnitId: units.stJoseph })).toBe(false);
  });
  it("a parish sees its own trips and drivers only", async () => {
    const officer = await principal(U.fleetSJ);
    const trips = await inT((tx) => listTrips(tx, officer));
    expect(trips.length).toBeGreaterThan(5);
    expect(trips.every((t) => [units.stJoseph, units.kambi, units.mlimani].includes(t.org_unit_id))).toBe(true);
    const drivers = await inT((tx) => listDrivers(tx, officer));
    expect(drivers.map((d) => d.name).sort()).toEqual(["Joseph Gitau", "Samuel Mwangi"]);
  });
});

describe("trips in the database", () => {
  it("starts as a request and moves only forward", async () => {
    await expect(inT((tx) => tx`INSERT INTO trips (tenant_id, number, vehicle_id, org_unit_id, purpose, destination, depart_at, return_at, requested_by, status)
      VALUES (${T}, 'T-X1', ${V["KCZ 115T"]}, ${units.stJoseph}, 'Sneaky', 'X', ${day(40)}, ${day(40, "12")}, ${U.fleetSJ}, 'approved')`)).rejects.toThrow(/starts as a request/);
    await expect(inT(async (tx) => tx`UPDATE trips SET status = 'completed' WHERE id = ${await request(tx, { out: day(41), back: day(41, "12") })}`))
      .rejects.toThrow(/cannot go from requested to completed/);
  });
  it("needs two approvals by two people, neither of them the requester", async () => {
    const ask = (tx: Tx) => request(tx, { out: day(42), back: day(42, "12") });
    await expect(inT(async (tx) => hodApprove(tx, await ask(tx), U.fleetSJ))).rejects.toThrow(/trips_hod_not_requester/);
    await expect(inT(async (tx) => finalApprove(tx, await ask(tx)))).rejects.toThrow(/cannot go from requested to approved/);
    await expect(inT(async (tx) => { const id = await ask(tx); await hodApprove(tx, id); await finalApprove(tx, id, U.priestSJ); })).rejects.toThrow(/trips_two_approvers/);
    await expect(inT(async (tx) => { const id = await ask(tx); await hodApprove(tx, id); await finalApprove(tx, id, U.fleetSJ); })).rejects.toThrow(/trips_maker_checker/);
    await expect(inT(async (tx) => tx`UPDATE trips SET status = 'hod_approved' WHERE id = ${await ask(tx)}`)).rejects.toThrow(/first approver/);
  });
  it("never books a vehicle or a driver twice for overlapping times", async () => {
    await expect(inT(async (tx) => {
      await approve(tx, await request(tx, { out: day(43, "08"), back: day(43, "12") }));
      await approve(tx, await request(tx, { out: day(43, "10"), back: day(43, "14"), vehicle: V["KMFA 345C"] }));
    })).rejects.toThrow(/trips_driver_overlap/);
    await expect(inT(async (tx) => {
      await approve(tx, await request(tx, { out: day(44, "08"), back: day(44, "12") }));
      await approve(tx, await request(tx, { out: day(44, "10"), back: day(44, "14"), driver: D["Daniel Kariuki"] }));
    })).rejects.toThrow(/trips_vehicle_overlap/);
  });
  it("refuses a driver whose licence has expired", async () => {
    await expect(inT(async (tx) => approve(tx, await request(tx, { out: day(45), back: day(45, "12"), driver: D["Paul Njenga"] }))))
      .rejects.toThrow(/no valid licence/);
  });
  it("odometer readings must agree in time order, and a completed trip is fixed", async () => {
    const [last] = await inT((tx) => tx<{ reading: number }[]>`SELECT max(reading)::int AS reading FROM vehicle_odometer_readings WHERE vehicle_id = ${V["KMFA 345C"]}`);
    await expect(inT(async (tx) => {
      const id = await request(tx, { out: new Date(Date.now() + 60_000).toISOString(), back: day(1, "20"), vehicle: V["KMFA 345C"], driver: D["Joseph Gitau"] });
      await approve(tx, id);
      await tx`UPDATE trips SET status = 'in_progress', started_at = now() + interval '2 minutes', start_odometer = ${last.reading - 50}, start_fuel = 4 WHERE id = ${id}`;
    })).rejects.toThrow(/Odometer .* is below/);
    const [done] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM trips WHERE status = 'completed' LIMIT 1`);
    await expect(inT((tx) => tx`UPDATE trips SET destination = 'Edited' WHERE id = ${done.id}`)).rejects.toThrow(/completed trip cannot change/);
    await expect(inT((tx) => tx`DELETE FROM trips WHERE id = ${done.id}`)).rejects.toThrow(/never deleted|permission denied/);
  });
});

describe("a service has a date but no time", () => {
  const D0 = "2031-03-09", D1 = "2031-03-10", D2 = "2031-03-11";
  const bike = () => V["KMFA 345C"];
  const fuel = (tx: Tx, at: string, odo: number) => tx`
    INSERT INTO fuel_entries (tenant_id, party_id, vehicle_id, org_unit_id, filled_at, litres, amount_minor, odometer, station, payment_method, created_by)
    VALUES (${T}, (SELECT party_id FROM fuel_entries LIMIT 1), ${bike()}, ${units.stJoseph}, ${at + ":00+03:00"}, 10, 180000, ${odo}, 'X', 'cash', ${U.fleetSJ})`;
  const repair = (tx: Tx, date: string, odo: number) => tx`
    INSERT INTO service_records (tenant_id, party_id, vehicle_id, org_unit_id, service_date, odometer, kind, garage, description, cost_minor, created_by)
    VALUES (${T}, (SELECT party_id FROM service_records WHERE party_id IS NOT NULL LIMIT 1), ${bike()}, ${units.stJoseph}, ${date}, ${odo}, 'repair', 'X', 'Same-day test', 0, ${U.fleetSJ})`;
  /** Runs the steps, then undoes them, so later tests see no readings from 2031. */
  const trial = async (fn: (tx: Tx) => Promise<unknown>) => {
    const undo = new Error("undo");
    await inT(async (tx) => { await fn(tx); throw undo; }).catch((e) => { if (e !== undo) throw e; });
  };

  it("accepts a repair after an afternoon reading, or before a morning one, on the same day", async () => {
    await trial(async (tx) => { await fuel(tx, `${D1}T15:00`, 500_000); await repair(tx, D1, 500_040); });
    await trial(async (tx) => { await fuel(tx, `${D1}T09:00`, 500_000); await repair(tx, D1, 499_990); });
  });
  it("accepts a reading entered later for the same day, whichever side of midday", async () => {
    await trial(async (tx) => { await repair(tx, D1, 500_040); await fuel(tx, `${D1}T15:00`, 500_000); });
    await trial(async (tx) => { await repair(tx, D1, 500_000); await fuel(tx, `${D1}T09:00`, 500_040); });
  });
  it("still refuses a repair that disagrees with another day, up to midnight in Nairobi", async () => {
    await expect(trial(async (tx) => { await fuel(tx, `${D0}T23:59`, 500_000); await repair(tx, D1, 499_999); })).rejects.toThrow(/is below the 500000 km/);
    await expect(trial(async (tx) => { await fuel(tx, `${D2}T00:01`, 500_000); await repair(tx, D1, 500_001); })).rejects.toThrow(/is above the 500000 km/);
    await expect(trial(async (tx) => { await repair(tx, D1, 500_000); await fuel(tx, `${D2}T08:00`, 499_999); })).rejects.toThrow(/is below the 500000 km/);
    await expect(trial(async (tx) => { await repair(tx, D1, 500_000); await fuel(tx, `${D0}T08:00`, 500_001); })).rejects.toThrow(/is above the 500000 km/);
  });
  it("still checks timed readings against each other within a day", async () => {
    await expect(trial(async (tx) => { await fuel(tx, `${D1}T09:00`, 500_000); await fuel(tx, `${D1}T15:00`, 499_999); })).rejects.toThrow(/is below/);
  });
  it("shows the day's highest reading as the current one", async () => {
    await trial(async (tx) => {
      await fuel(tx, `${D1}T15:00`, 500_000); await repair(tx, D1, 500_040);
      expect((await odometers(tx, [bike()])).get(bike())?.reading).toBe(500_040);
    });
  });
});

describe("fuel, service and documents are never edited or deleted", () => {
  it("only a void with a reason is allowed, once", async () => {
    const [f] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM fuel_entries WHERE voided_at IS NULL LIMIT 1`);
    await expect(inT((tx) => tx`UPDATE fuel_entries SET litres = 1 WHERE id = ${f.id}`)).rejects.toThrow(/cannot be edited/);
    await expect(inT((tx) => tx`DELETE FROM fuel_entries WHERE id = ${f.id}`)).rejects.toThrow(/never deleted|permission denied/);
    await inT((tx) => tx`UPDATE fuel_entries SET voided_at = now(), voided_by = ${U.fleetSJ}, void_reason = 'Duplicate receipt' WHERE id = ${f.id}`);
    await expect(inT((tx) => tx`UPDATE fuel_entries SET void_reason = 'Changed' WHERE id = ${f.id}`)).rejects.toThrow(/voided .* cannot change/);
  });
  it("a price per litre outside KES 50 to 500 is refused (misplaced decimal point)", async () => {
    await expect(inT((tx) => tx`INSERT INTO fuel_entries (tenant_id, party_id, vehicle_id, org_unit_id, filled_at, litres, amount_minor, odometer, station, payment_method, created_by)
      VALUES (${T}, (SELECT party_id FROM fuel_entries LIMIT 1), ${V["KCZ 115T"]}, ${units.stJoseph}, now(), 40, 67000, 999999, 'X', 'cash', ${U.fleetSJ})`)).rejects.toThrow(/check/i);
  });
});

describe("custody: institutions and unallocated vehicles", () => {
  const today = new Date().toISOString().slice(0, 10);
  it("an institution's vehicle answers to the unit it reports to; the parish and the Financial Administrator see it", async () => {
    const [c] = await inT((tx) => tx<{ org_unit_id: string; holder_kind: string }[]>`
      SELECT org_unit_id, holder_kind FROM vehicle_custodians WHERE vehicle_id = ${V["KDC 410M"]} AND valid_to IS NULL`);
    expect(c).toMatchObject({ holder_kind: "institution", org_unit_id: units.stJoseph });
    const officer = await principal(U.fleetSJ), dfa = await principal(U.dfa);
    const seen = await inT((tx) => loadVehicles(tx, officer, today));
    expect(seen.find((v) => v.registration_no === "KDC 410M")?.custodian_institution).toBe("St. Joseph Comprehensive School");
    const dfaSees = await inT((tx) => loadVehicles(tx, dfa, today));
    expect(dfaSees.map((v) => v.registration_no)).toEqual(expect.arrayContaining(["KDC 410M", "KDK 118A", "KCX 207L"]));
  });

  it("an unallocated vehicle returns to the Diocese: parishes stop seeing it and it cannot be booked", async () => {
    const officer = await principal(U.fleetSJ);
    const seen = (await inT((tx) => loadVehicles(tx, officer, today))).map((v) => v.registration_no);
    expect(seen).not.toContain("KCX 207L");
    expect(seen).not.toContain("KDK 118A");
    const [c] = await inT((tx) => tx<{ org_unit_id: string; unallocated_reason: string }[]>`
      SELECT org_unit_id, unallocated_reason FROM vehicle_custodians WHERE vehicle_id = ${V["KCX 207L"]} AND valid_to IS NULL`);
    expect(c).toMatchObject({ org_unit_id: units.dio, unallocated_reason: "custodian_deceased" });
    await expect(inT((tx) => request(tx, { out: day(50), back: day(50, "12"), vehicle: V["KDK 118A"] }))).rejects.toThrow(/unallocated/);
  });

  it("holder rules are enforced by the database, and custody history cannot be rewritten", async () => {
    await expect(inT((tx) => tx`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, person_id, holder_kind, unallocated_reason, valid_from, reason)
      VALUES (${T}, ${V["KDK 118A"]}, ${units.dio}, (SELECT person_id FROM drivers WHERE id = ${D["Samuel Mwangi"]}),
              'unallocated', 'other', '2099-01-01', 'Test')`)).rejects.toThrow(/unallocated_person|check/i);
    await expect(inT((tx) => tx`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, holder_kind, valid_from, reason)
      VALUES (${T}, ${V["KDK 118A"]}, ${units.dio}, 'institution', '2099-01-01', 'Test')`)).rejects.toThrow(/institution|check/i);
    await expect(inT((tx) => tx`UPDATE vehicle_custodians SET unallocated_reason = 'other' WHERE vehicle_id = ${V["KCX 207L"]} AND valid_to IS NULL`))
      .rejects.toThrow(/immutable/);
  });
});
