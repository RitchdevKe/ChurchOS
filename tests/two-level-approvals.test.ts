/**
 * Vehicle requests end to end below the screens: who may ask for which vehicle, who is told,
 * what each person can decide, and that notifications stay with their owner and diocese.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { loadPrincipal } from "@/lib/rbac/authz";
import { bookableVehicles, requestUnits, tripDecision } from "@/lib/fleet/booking";
import { listTrips } from "@/lib/fleet/ops-queries";
import { myApprovals } from "@/lib/approvals";
import { myNotices, nearestHolders, noticeCounts, notify, resolveNotices } from "@/lib/notifications";
import { MENU, MENU_GROUPS, MODULES } from "@/lib/modules";
import { seedDepartments } from "../scripts/lib/seed-departments";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let units: Record<string, string>;
let pool: string;

const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const principal = (u: string) => inT((tx) => loadPrincipal(tx, T, u));
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const window = (n: number) => ({ depart: `${day(n)}T09:00:00+03:00`, ret: `${day(n)}T15:00:00+03:00`, departDay: day(n), returnDay: day(n) });

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  units = data.tenants.mwangaza.units;
  U = { ...data.tenants.mwangaza.users };
  const admin = postgres(process.env.TEST_DATABASE_ADMIN_URL!, { max: 1, onnotice: () => {} });
  const [x] = await admin<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${T} AND kind = 'registered_trustees'`;
  Object.assign(U, await admin.begin((tx) => seedDepartments(tx as unknown as postgres.Sql, {
    T1: T, finance: units.curiaFin, trustees: x.id, curia: data.tenants.mwangaza.fes.curia, fleet: U.fleet, password: "test-password-123" })));
  const [v] = await admin<{ id: string }[]>`SELECT id FROM vehicles WHERE tenant_id = ${T} AND registration_no = 'KDJ 640P'`;
  pool = v.id;
  await admin.end();
});
afterAll(async () => { await closeSql(); });

async function ask(tx: Tx, n: number, by = U.staffFinance) {
  const w = window(n);
  const [r] = await tx<{ id: string }[]>`
    INSERT INTO trips (tenant_id, number, vehicle_id, org_unit_id, requesting_unit_id, purpose, destination, depart_at, return_at, requested_by)
    VALUES (${T}, ${`T-${n}-${Math.random().toString(36).slice(2, 7)}`}, ${pool}, ${units.curiaFin}, ${units.curiaFin}, 'Bank run', 'Thika', ${w.depart}, ${w.ret}, ${by}) RETURNING id`;
  return r.id;
}

describe("which vehicles a person may ask for", () => {
  it("staff see the diocesan pool, not parish cars or cars given to a person", async () => {
    const staff = await principal(U.staffFinance);
    const regs = (await inT((tx) => bookableVehicles(tx, staff, { ...window(20), passengers: 1 }))).map((v) => v.registration_no);
    expect(regs).toContain("KDJ 640P");
    expect(regs).not.toContain("KDA 482M"); // the Bishop's car
    expect(regs).not.toContain("KCZ 115T"); // St. Joseph Parish
    expect(regs).not.toContain("KCX 207L"); // unallocated
    expect(await inT((tx) => requestUnits(tx, staff))).toMatchObject([{ id: units.curiaFin }]);
  });
  it("a parish officer sees the parish's cars and the pool", async () => {
    const officer = await principal(U.fleetSJ);
    const regs = (await inT((tx) => bookableVehicles(tx, officer, { ...window(20), passengers: 1 }))).map((v) => v.registration_no);
    expect(regs).toEqual(expect.arrayContaining(["KCZ 115T", "KDJ 640P"]));
    expect(regs).not.toContain("KDE 903Q"); // Holy Family Parish
  });
  it("says why a vehicle is not free: seats, insurance dates, or a booking", async () => {
    const staff = await principal(U.staffFinance);
    const one = async (n: number, passengers: number) => (await inT((tx) => bookableVehicles(tx, staff, { ...window(n), passengers, vehicleId: pool })))[0];
    expect(await one(20, 4)).toMatchObject({ free: true, why: null });
    expect((await one(20, 5)).why).toMatch(/Seats 4/);
    expect((await one(400, 1)).why).toMatch(/insurance/i);
    await inT(async (tx) => {
      const id = await ask(tx, 21);
      const [daniel] = await tx<{ id: string }[]>`SELECT d.id FROM drivers d JOIN persons p ON p.id = d.person_id WHERE p.full_name = 'Daniel Kariuki'`;
      await tx`UPDATE trips SET status = 'hod_approved', hod_decided_by = ${U.hodFinance}, hod_decided_at = now() WHERE id = ${id}`;
      await tx`UPDATE trips SET status = 'approved', driver_id = ${daniel.id}, decided_by = ${U.fleet}, decided_at = now() WHERE id = ${id}`;
    });
    expect((await one(21, 1)).why).toMatch(/booked/i);
  });
});

describe("who decides", () => {
  it("the department's own head is told first, then the transport office, never the super administrator while others can", async () => {
    expect(await inT((tx) => nearestHolders(tx, "fleet.trip.verify", units.curiaFin, [U.staffFinance]))).toEqual([U.hodFinance]);
    expect(await inT((tx) => nearestHolders(tx, "fleet.trip.approve", units.curiaFin, [U.staffFinance, U.hodFinance]))).toEqual([U.fleet]);
    // The priest and the delegate standing in for him are equally near.
    expect((await inT((tx) => nearestHolders(tx, "fleet.trip.verify", units.stJoseph))).sort()).toEqual([U.priestSJ, U.asstSJ].sort());
  });
  it("nobody decides their own request, or both levels", async () => {
    const [staff, hod, fleet, priest] = await Promise.all([U.staffFinance, U.hodFinance, U.fleet, U.priestSJ].map(principal));
    const t = { status: "requested", requested_by: U.staffFinance, hod_decided_by: null as string | null, requesting_unit_id: units.curiaFin, org_unit_id: units.curiaFin };
    expect([staff, hod, fleet, priest].map((p) => tripDecision(p, t))).toEqual([null, "hod", null, null]);
    expect(tripDecision(hod, { ...t, requested_by: U.hodFinance })).toBeNull();
    const second = { ...t, status: "hod_approved", hod_decided_by: U.hodFinance };
    expect([staff, hod, fleet, priest].map((p) => tripDecision(p, second))).toEqual([null, null, "transport", null]);
    expect(tripDecision(fleet, { ...second, hod_decided_by: U.fleet })).toBeNull();
    expect(tripDecision(fleet, { ...second, status: "approved" })).toBeNull();
  });
  it("the approvals inbox follows the request from one approver to the next, and the requester always sees it", async () => {
    const [staff, hod, fleet, priest] = await Promise.all([U.staffFinance, U.hodFinance, U.fleet, U.priestSJ].map(principal));
    const id = await inT((tx) => ask(tx, 25));
    const waits = async () => Promise.all([hod, fleet].map(async (p) => (await inT((tx) => myApprovals(tx, p))).some((a) => a.id === id)));
    expect(await waits()).toEqual([true, false]);
    await inT((tx) => tx`UPDATE trips SET status = 'hod_approved', hod_decided_by = ${U.hodFinance}, hod_decided_at = now() WHERE id = ${id}`);
    expect(await waits()).toEqual([false, true]);
    expect((await inT((tx) => listTrips(tx, staff, { id }))).length).toBe(1);
    expect((await inT((tx) => listTrips(tx, staff, { mine: true }))).every((t) => t.requested_by === U.staffFinance)).toBe(true);
    expect((await inT((tx) => listTrips(tx, priest, { id }))).length).toBe(0);
  });
});

describe("notifications", () => {
  it("reach only the people told, stop asking once decided, and stay in the diocese", async () => {
    const id = await inT((tx) => ask(tx, 27));
    const notice = { title: "Vehicle request needs your approval", href: `/fleet/trips/${id}`, entityType: "trips", entityId: id, needsAction: true };
    expect((await inT((tx) => notify(tx, [U.hodFinance, U.hodFinance], notice))).length).toBe(1);
    expect(await inT((tx) => noticeCounts(tx, U.hodFinance))).toEqual({ unread: 1, waiting: 1 });
    expect(await inT((tx) => noticeCounts(tx, U.staffFinance))).toEqual({ unread: 0, waiting: 0 });
    await inT((tx) => resolveNotices(tx, "trips", id));
    expect((await inT((tx) => noticeCounts(tx, U.hodFinance))).waiting).toBe(0);
    expect((await inT((tx) => myNotices(tx, U.hodFinance)))[0]).toMatchObject({ open: false, read: false });
    const other = await withTenant({ tenantId: data.tenants.tumaini.id }, (tx) => myNotices(tx, U.hodFinance));
    expect(other).toEqual([]);
    // Links only ever point inside the app.
    await expect(inT((tx) => notify(tx, [U.hodFinance], { ...notice, href: "//elsewhere.example" }))).rejects.toThrow(/check/i);
  });
});

describe("units and menu", () => {
  it("a presbytery sits under a parish, a secretariat under the diocese", async () => {
    const unit = (tx: Tx, kind: string, parent: string) => tx`
      WITH u AS (INSERT INTO org_units (tenant_id, kind, name, code) VALUES (${T}, ${kind}, 'Test unit', ${"T" + Math.random().toString(36).slice(2, 8).toUpperCase()}) RETURNING id)
      SELECT id FROM u`.then(([u]) => tx`INSERT INTO org_unit_relationships (tenant_id, child_id, parent_id, valid_from, reason) VALUES (${T}, ${u.id}, ${parent}, current_date, 'Test')`);
    await inT((tx) => unit(tx, "presbytery", units.stJoseph));
    await inT((tx) => unit(tx, "secretariat", units.dio));
    await expect(inT((tx) => unit(tx, "secretariat", units.stJoseph))).rejects.toThrow(/secretariat must sit under the diocese/);
  });
  it("the menu shows only current modules and working pages; Collections stays", () => {
    expect(MENU.map((m) => m.id)).toEqual(["dashboard", "registration", "finance", "expenditure", "accounting", "fleet", "welfare", "settings"]);
    expect(MENU.find((m) => m.id === "finance")!.subs.map((s) => s.slug)).toContain("collections");
    expect(MENU.find((m) => m.id === "fleet")!.subs.map((s) => s.slug)).not.toContain("leasing");
    expect(MODULES.filter((m) => m.retired).map((m) => m.id)).toEqual(["operations", "assets", "hr_payroll", "communications", "reports"]);
    // Every working page is in the sidebar once, and every sidebar entry is a real page.
    const pages = MENU.flatMap((m) => m.subs.map((s) => `${m.slug}/${s.slug}`));
    expect(MENU_GROUPS.flatMap((g) => g.entries.map((e) => e.page)).sort()).toEqual(pages.sort());
  });
});
