/**
 * Premium payments and balances, and the vehicle workbook: fuel out and in, and the
 * head of department's one-time sign-off. Runs as the restricted app role.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { loadPrincipal } from "@/lib/rbac/authz";
import { listTrips } from "@/lib/fleet/ops-queries";
import { canSignOff } from "@/lib/fleet/booking";
import { premiumPosition, premiumRows } from "@/lib/fleet/premiums";
import { backTo, currentHref } from "@/components/shell/nav";
import { menuFor } from "@/lib/modules";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult, T: string, U: Record<string, string>, V: Record<string, string>;
beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id; U = data.tenants.mwangaza.users;
  V = await withTenant({ tenantId: T }, async (tx) =>
    Object.fromEntries((await tx<{ id: string; registration_no: string }[]>`SELECT id, registration_no FROM vehicles`).map((v) => [v.registration_no, v.id])));
});
afterAll(async () => { await closeSql(); });
const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const hilux = async (tx: Tx) => (await premiumRows(tx, [V["KCZ 115T"]], today)).find((r) => r.status === "in_force" && r.paid > 0n)!;
const pay = (tx: Tx, policy: string, minor: bigint, ref: string) => tx<{ id: string }[]>`
  INSERT INTO insurance_payments (tenant_id, policy_id, paid_on, amount_minor, method, reference, created_by)
  VALUES (${T}, ${policy}, ${today}, ${minor.toString()}, 'mpesa', ${ref}, ${U.fleet}) RETURNING id`;
const rollback = async (fn: (tx: Tx) => Promise<void>) => {
  await expect(inT(async (tx) => { await fn(tx); throw new Error("undo"); })).rejects.toThrow("undo");
};

describe("premiums", () => {
  it("states", () => {
    const at = (over: object) => premiumPosition({ status: "in_force", total: 100n, paid: 40n, due: "2026-01-10", ...over }, "2026-01-10");
    expect(at({})).toEqual({ state: "owing", balance: 60n });
    expect(at({ due: "2026-01-09" }).state).toBe("overdue");
    expect(at({ paid: 100n })).toEqual({ state: "paid", balance: 0n });
    expect(at({ paid: 0n, due: null })).toEqual({ state: "untracked", balance: 0n });
    expect(at({ status: "cancelled" }).balance).toBe(0n);
  });
  it("the balance falls with each payment, and a void restores it", () => rollback(async (tx) => {
    const before = await hilux(tx);
    expect(before.state).toBe("overdue");
    const [p] = await pay(tx, before.id, before.balance, "T-FULL");
    expect(await hilux(tx)).toMatchObject({ state: "paid", balance: 0n });
    await tx`UPDATE insurance_payments SET voided_at = now(), voided_by = ${U.fleet}, void_reason = 'Wrong policy' WHERE id = ${p.id}`;
    expect((await hilux(tx)).balance).toBe(before.balance);
  }));
  it("never overpaid, repeated, edited or deleted", async () => {
    const r = await inT(hilux);
    await expect(inT((tx) => pay(tx, r.id, r.balance + 1n, "T-OVER"))).rejects.toThrow(/cannot exceed the premium/);
    await expect(inT(async (tx) => { await pay(tx, r.id, 100n, "T-1"); await pay(tx, r.id, 100n, "t-1"); })).rejects.toThrow(/insurance_payments_once/);
    await expect(inT((tx) => tx`UPDATE insurance_payments SET amount_minor = 1 WHERE policy_id = ${r.id}`)).rejects.toThrow(/cannot be edited/);
    await expect(inT((tx) => tx`DELETE FROM insurance_payments WHERE policy_id = ${r.id}`)).rejects.toThrow(/never deleted|permission denied/);
  });
  it("two payments at once cannot overpay", async () => {
    const r = await inT(hilux);
    const results = await Promise.allSettled(["T-A", "T-B"].map((ref) => inT((tx) => pay(tx, r.id, r.balance, ref))));
    expect(results.filter((x) => x.status === "fulfilled").length).toBe(1);
  });
  it("another diocese sees none of it", async () => {
    const other = Object.values(data.tenants).find((t) => t.id !== T)!.id;
    const [{ n }] = await withTenant({ tenantId: other }, (tx) => tx<{ n: number }[]>`SELECT count(*)::int AS n FROM insurance_payments WHERE tenant_id = ${T}`);
    expect(n).toBe(0);
  });
});

describe("workbook", () => {
  const out = async (tx: Tx) => (await tx<{ id: string; start_odometer: number }[]>`SELECT id, start_odometer FROM trips WHERE status = 'in_progress' LIMIT 1`)[0];
  it("needs the fuel level on return, and fixes the level it left with", async () => {
    await expect(inT(async (tx) => { const t = await out(tx); await tx`UPDATE trips SET status = 'completed', ended_at = now(), end_odometer = ${t.start_odometer + 5} WHERE id = ${t.id}`; }))
      .rejects.toThrow(/fuel level when the vehicle returns/);
    await expect(inT(async (tx) => { const t = await out(tx);
      await tx`UPDATE trips SET status = 'completed', ended_at = now(), end_odometer = ${t.start_odometer + 5}, end_fuel = 3, start_fuel = 1 WHERE id = ${t.id}`; })).rejects.toThrow();
  });
  it("lists an entry under the day the vehicle left, not the day it was booked for", () => rollback(async (tx) => {
    const p = await loadPrincipal(tx, T, U.fleet);
    const t = await out(tx);
    await tx`UPDATE trips SET status = 'completed', ended_at = now(), end_odometer = ${t.start_odometer + 5}, end_fuel = 3 WHERE id = ${t.id}`;
    const left = async (from: string, to: string) => (await listTrips(tx, p, { from, to })).some((x) => x.id === t.id);
    const [{ d, before }] = await tx<{ d: string; before: string }[]>`SELECT (started_at AT TIME ZONE 'Africa/Nairobi')::date::text AS d,
      ((started_at AT TIME ZONE 'Africa/Nairobi')::date - 1)::text AS before FROM trips WHERE id = ${t.id}`;
    expect(await left(d, d)).toBe(true);
    expect(await left(before, before)).toBe(false);
  }));
  it("needs the fuel level on departure", async () => {
    await expect(inT(async (tx) => tx`UPDATE trips SET status = 'in_progress', started_at = now(), start_odometer = 2000000 WHERE id = (SELECT id FROM trips WHERE status = 'approved' LIMIT 1)`))
      .rejects.toThrow(/fuel level when the vehicle leaves/);
  });
  it("is signed once, by the head of department and not the requester, changing nothing else", async () => {
    const [priest, requester] = await Promise.all([U.priestSJ, U.fleetSJ].map((u) => inT((tx) => loadPrincipal(tx, T, u))));
    const [t] = await inT((tx) => listTrips(tx, priest, { unsigned: true }));
    expect(canSignOff(priest, t)).toBe(true);
    expect(canSignOff(requester, t)).toBe(false);
    const sign = (tx: Tx, by: string) => tx`UPDATE trips SET signed_off_by = ${by}, signed_off_at = now() WHERE id = ${t.id}`;
    await expect(inT((tx) => sign(tx, t.requested_by))).rejects.toThrow(/trips_signoff_not_requester/);
    await expect(inT((tx) => tx`UPDATE trips SET signed_off_by = ${U.priestSJ}, signed_off_at = now(), end_fuel = 8 WHERE id = ${t.id}`)).rejects.toThrow(/changes nothing else/);
    await inT((tx) => sign(tx, U.priestSJ));
    await expect(inT((tx) => sign(tx, U.priestSJ))).rejects.toThrow(/already signed off/);
    expect((await inT((tx) => listTrips(tx, priest, { unsigned: true }))).map((x) => x.id)).not.toContain(t.id);
  });
});

it("the sidebar marks the page a record belongs to", () => {
  const nav = menuFor(() => true);
  expect(currentHref(nav, "/fleet/vehicles/abc")).toBe("/fleet");
  expect(currentHref(nav, "/fleet/trips/abc")).toBe("/fleet/logistics");
  expect(currentHref(nav, "/fleet/insurance")).toBe("/fleet/insurance");
  expect(currentHref(nav, "/home")).toBe("/home");
  expect(currentHref(nav, "/requests/desk")).toBe("/home");
  expect(currentHref(nav, "/dashboard")).toBe("/dashboard");
  expect(currentHref(nav, "/nowhere")).toBeNull();
  // Everyone has Quick stats, even with no permissions at all.
  expect(menuFor((_, s) => !!s.everyone)).toMatchObject([{ id: "dashboard", links: [{ label: "Quick stats", href: "/home" }] }]);
  expect(nav[0]).toMatchObject({ label: "Dashboard", links: [{ label: "Overview" }, { label: "Quick stats" }] });
});

it("back buttons lead to where someone set out from", () => {
  const to = (path: string, origin: string | null) => backTo(path, origin)?.href ?? null;
  expect(to("/dashboard", "/dashboard")).toBeNull();
  expect(to("/home", "/home")).toBeNull();
  // Request pages lead to Quick stats from its cards, the phone bar and the Overview alike.
  for (const page of ["/requests/vehicle", "/requests/service/new"]) for (const from of ["/home", "/dashboard", null]) expect(to(page, from)).toBe("/home");
  for (const tab of ["/requests", "/requests/desk", "/approvals", "/notifications"]) expect(to(tab, tab)).toBe("/home");
  expect(to("/fleet/trips/abc", "/approvals")).toBe("/approvals");
  expect(to("/requests/service/abc", "/requests/desk")).toBe("/requests/desk");
  expect(to("/fleet", "/home")).toBe("/home");
  expect(to("/fleet", null)).toBeNull();
  expect(to("/fleet", "/elsewhere")).toBeNull();
});
