/**
 * The priests' portal and clergy records, driven through the same server actions the screens use:
 * who sees and does what at each step, allowances with two people, and what a confirmed death closes.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import type { AppContext } from "@/lib/auth/session";

let ctx: AppContext;
class Redirect extends Error { constructor(public to: string) { super("redirect"); } }
vi.mock("@/lib/auth/session", () => ({ requireContext: async () => ctx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); }, unstable_rethrow: (e: unknown) => { if (e instanceof Redirect) throw e; } }));
vi.mock("@/lib/notification-mail", () => ({ emailNotices: () => {} }));

import { closeSql, withTenant, type Tx } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { listService, serviceEvents } from "@/lib/requests/service";
import { deathOf, lastMonth, listAllowances, listClergy, nextMonth, statusHistory } from "@/lib/clergy/clergy";
import { myApprovals } from "@/lib/approvals";
import * as req from "@/app/(app)/requests/actions";
import * as clergy from "@/app/(app)/welfare/clergy/actions";
import { GET as exportAllowances } from "@/app/api/allowances/export/route";
import { seedDepartments } from "../scripts/lib/seed-departments";
import { seedClergy } from "../scripts/lib/seed-clergy";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult, T: string, units: Record<string, string>;
let U: Record<string, string>, C: Awaited<ReturnType<typeof seedClergy>>;
const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const form = (o: Record<string, string> = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
async function as(userId: string) {
  const principal = await inT((tx) => loadPrincipal(tx, T, userId));
  ctx = { principal, user: { id: userId, displayName: "x", email: "x", mfaEnrolled: false, mfaRecoveryRequired: false },
    tenant: { id: T, name: "x", shortCode: "x", timezone: "Africa/Nairobi", baseCurrency: "KES", labels: {}, logoVersion: null } } as unknown as AppContext;
  return principal;
}
async function ask(by: string, departmentId = units.curiaFin, subject = "Roof repair") {
  await as(by);
  try { const r = await req.askDepartment(undefined, form({ departmentId, subject, details: "The presbytery roof leaks." })); throw new Error(JSON.stringify(r)); }
  catch (e) { if (e instanceof Redirect) return e.to.split("/").pop()!; throw e; }
}
const get = async (by: string, id: string) => { const p = await as(by); return (await inT((tx) => listService(tx, p, { id })))[0]; };

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  units = data.tenants.mwangaza.units;
  U = { ...data.tenants.mwangaza.users };
  const admin = postgres(process.env.TEST_DATABASE_ADMIN_URL!, { max: 1, onnotice: () => {} });
  const [x] = await admin<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${T} AND kind = 'registered_trustees'`;
  await admin.begin(async (tx) => {
    const sql = tx as unknown as postgres.Sql;
    Object.assign(U, await seedDepartments(sql, { T1: T, finance: units.curiaFin, trustees: x.id, curia: data.tenants.mwangaza.fes.curia, fleet: U.fleet, password: "test-password-123" }));
    C = await seedClergy(sql, { T1: T });
  });
  await admin.end();
});
afterAll(async () => { await closeSql(); });

describe("service requests", () => {
  it("runs from a priest's request to a decision, with two people in the department", async () => {
    const id = await ask(C.asst);
    expect((await get(C.asst, id)).status).toBe("received");

    await as(U.hodFinance);
    expect(await req.assignRequest(id, undefined, form({ userId: U.staffFinance, note: "Check the budget first" }))).toMatchObject({ ok: "Assigned to Brian Karanja." });
    await as(U.staffFinance);
    expect((await req.appraiseRequest(id, undefined, form({ findings: "Needs new sheets", recommendation: "approve" })))?.error).toBeTruthy(); // not started
    expect((await req.startReview(id, undefined, form()))?.ok).toBeTruthy();
    expect((await req.approveRequest(id, undefined, form()))?.error).toMatch(/not authorised/);
    expect((await req.appraiseRequest(id, undefined, form({ findings: "Needs new sheets", recommendation: "approve", cost: "45,000" })))?.ok).toMatch(/sent for a decision/);

    // The requester follows it, without the department's notes, findings or cost.
    const p = await as(C.asst);
    const events = await inT((tx) => serviceEvents(tx, id, false));
    expect(events.map((e) => e.kind)).toEqual(["created", "assigned", "review_started"]);
    expect((await req.approveRequest(id, undefined, form()))?.error).toBeTruthy();
    expect(can(p, "requests.service.approve")).toBe(false);

    const hod = await as(U.hodFinance);
    expect((await inT((tx) => myApprovals(tx, hod))).find((a) => a.id === id)?.kind).toBe("Service request · decide");
    expect((await req.approveRequest(id, undefined, form({ note: "Go ahead" })))?.ok).toMatch(/approved/);
    expect((await req.rejectRequest(id, undefined, form({ note: "Changed my mind" })))?.error).toMatch(/closed/);
    expect(await get(C.asst, id)).toMatchObject({ status: "approved", decision_note: "Go ahead" });
    const [n] = await inT((tx) => tx<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE entity_id = ${id} AND needs_action AND resolved_at IS NULL`);
    expect(n.n).toBe(0);
  });

  it("whoever appraises cannot decide, even as head of department", async () => {
    const id = await ask(C.asst);
    await as(U.hodFinance);
    await req.assignRequest(id, undefined, form({ userId: U.hodFinance }));
    await req.startReview(id, undefined, form());
    await req.appraiseRequest(id, undefined, form({ findings: "Looks fine to me", recommendation: "approve" }));
    expect((await req.approveRequest(id, undefined, form()))?.error).toMatch(/another person must decide/);
    expect((await req.rejectRequest(id, undefined, form({ note: "Turning it down" })))?.error).toMatch(/another person must decide/);
    await expect(inT((tx) => tx`UPDATE service_requests SET status = 'approved', decided_by = ${U.hodFinance}, decided_at = now() WHERE id = ${id}`)).rejects.toThrow(/two_people/);
  });

  it("nobody handles their own request, and other people cannot see it", async () => {
    const id = await ask(U.hodFinance);
    await as(U.hodFinance);
    expect((await req.assignRequest(id, undefined, form({ userId: U.staffFinance })))?.error).toBeTruthy();
    expect((await req.rejectRequest(id, undefined, form({ note: "no thanks" })))?.error).toBeTruthy();
    expect(await get(C.asst, id)).toBeUndefined();
    expect(await get(U.staffFinance, id)).toBeUndefined();
    expect(await get(U.kambi, id)).toBeUndefined();
    expect((await req.addNote(id, undefined, form({ note: "Let me in" })))?.error).toBeTruthy();
  });

  it("can be sent back, reassigned, referred and withdrawn, starting afresh each time", async () => {
    const id = await ask(C.asst);
    const appraise = async () => { await as(U.staffFinance); await req.startReview(id, undefined, form()); return req.appraiseRequest(id, undefined, form({ findings: "First look done", recommendation: "reject" })); };
    await as(U.hodFinance);
    await req.assignRequest(id, undefined, form({ userId: U.staffFinance }));
    expect((await appraise())?.ok).toBeTruthy();
    await as(U.hodFinance);
    expect((await req.returnRequest(id, undefined, form({ note: "Get a quotation" })))?.ok).toMatch(/Sent back/);
    expect(await get(U.hodFinance, id)).toMatchObject({ status: "pending", appraised_by: null });
    expect((await appraise())?.ok).toBeTruthy();
    await as(U.hodFinance);
    expect((await req.referRequest(id, undefined, form({ departmentId: units.dio, note: "This is for the chancery" })))?.ok).toMatch(/Sent to/);
    expect(await get(C.asst, id)).toMatchObject({ status: "received", department_id: units.dio, assigned_to: null });
    expect(await get(U.staffFinance, id)).toBeUndefined();
    await as(C.asst);
    expect((await req.withdrawRequest(id, undefined, form()))?.ok).toBeTruthy();
  });

  it("department notes stay in the department unless shared, and history is permanent", async () => {
    const id = await ask(C.asst);
    await as(U.hodFinance);
    await req.addNote(id, undefined, form({ note: "Second leak this year" }));
    await req.addNote(id, undefined, form({ note: "We will visit on Monday", visible: "on" }));
    const notes = (all: boolean) => inT(async (tx) => (await serviceEvents(tx, id, all)).filter((e) => e.kind === "note").map((e) => e.note));
    expect(await notes(false)).toEqual(["We will visit on Monday"]);
    expect(await notes(true)).toHaveLength(2);
    await expect(inT((tx) => tx`DELETE FROM service_request_events WHERE request_id = ${id}`)).rejects.toThrow();
    await expect(inT((tx) => tx`UPDATE service_requests SET subject = 'Something else' WHERE id = ${id}`)).rejects.toThrow(/fixed/);
  });
});

describe("clergy status and allowances", () => {
  it("months roll over the year end", () => {
    expect([nextMonth("2026-12"), nextMonth("2026-09"), lastMonth("2027-01-01"), lastMonth("2026-03-01")]).toEqual(["2027-01", "2026-10", "2026-12", "2026-02"]);
  });

  it("keeps the history when a status changes, and refuses dates out of order", async () => {
    await as(C.officer);
    expect((await clergy.changeStatus(C.ppPerson, undefined, form({ status: "sabbatical", from: "2026-08-01", returnOn: "2027-08-01", place: "Rome" })))?.ok).toBeTruthy();
    expect((await clergy.changeStatus(C.ppPerson, undefined, form({ status: "retired", from: "2026-07-01" })))?.error).toMatch(/must start after/);
    expect((await clergy.changeStatus(C.ppPerson, undefined, form({ status: "deceased", from: "2026-09-01" })))?.error).toMatch(/Choose/);
    expect((await inT((tx) => statusHistory(tx, C.ppPerson))).map((h) => [h.status, h.valid_to])).toEqual([["sabbatical", null], ["ministry", "2026-08-01"]]);
    await as(C.asst);
    expect((await clergy.changeStatus(C.ppPerson, undefined, form({ status: "ministry", from: "2026-09-01" })))?.error).toMatch(/not authorised/);
  });

  it("an allowance needs a second person, and lists only the months it covers", async () => {
    await as(C.officer);
    expect((await clergy.requestAllowance(C.ppPerson, undefined, form({ kind: "upkeep", amount: "9000", from: "2026-05" })))?.error).toMatch(/already have/);
    expect((await clergy.requestAllowance(C.ppPerson, undefined, form({ kind: "housing", amount: "12,500.50", from: "2026-05" })))?.ok).toBeTruthy();
    const officer = ctx.principal;
    const id = (await inT((tx) => listAllowances(tx, officer, { personId: C.ppPerson, pending: true })))[0].id;
    expect((await clergy.approveAllowance(C.ppPerson, id, undefined, form()))?.error).toBeTruthy();
    await expect(inT((tx) => tx`UPDATE clergy_allowances SET status = 'approved', decided_by = ${C.officer}, decided_at = now() WHERE id = ${id}`)).rejects.toThrow(/maker_checker/);
    const bishop = await as(C.bishop);
    expect((await inT((tx) => myApprovals(tx, bishop))).some((a) => a.id === id)).toBe(true);
    expect((await clergy.approveAllowance(C.ppPerson, id, undefined, form()))?.ok).toBe("Allowance approved.");
    await as(C.officer);
    expect((await clergy.endAllowance(C.ppPerson, id, undefined, form({ last: "2026-07", reason: "Moved house" })))?.ok).toMatch(/July 2026/);
    const has = async (month: string) => (await inT((tx) => listAllowances(tx, officer, { month }))).some((a) => a.id === id);
    expect([await has("2026-04"), await has("2026-05"), await has("2026-07"), await has("2026-08")]).toEqual([false, true, true, false]);
    const csv = await (await exportAllowances(new Request("http://x/api?month=2026-05"))).text();
    expect(csv).toContain('"Housing","12500.50"');
    await as(C.asst);
    expect((await exportAllowances(new Request("http://x/api?month=2026-05"))).status).toBe(403);
  });
});

describe("when a priest dies", () => {
  it("changes nothing until a second person confirms, then closes everything and lists what is left", async () => {
    // Give him a car, a request of his own, and one he is handling (as extra department staff).
    const admin = postgres(process.env.TEST_DATABASE_ADMIN_URL!, { max: 1, onnotice: () => {} });
    await admin`INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, scope_org_unit_id, reason)
      SELECT ${T}, ${C.asst}, id, 'org_unit', ${units.curiaFin}, 'Test' FROM roles WHERE tenant_id = ${T} AND code = 'department_staff'`;
    const [car] = await admin<{ id: string }[]>`SELECT id FROM vehicles WHERE tenant_id = ${T} AND registration_no = 'KDJ 640P'`;
    await admin`UPDATE vehicle_custodians SET valid_to = '2026-06-01' WHERE vehicle_id = ${car.id} AND valid_to IS NULL`;
    await admin`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, person_id, valid_from, reason, created_by) VALUES (${T}, ${car.id}, ${units.stJoseph}, ${C.asstPerson}, '2026-06-01', 'Test', ${U.fleet})`;
    await admin`INSERT INTO sessions (tenant_id, user_id, token_hash, expires_at) VALUES (${T}, ${C.asst}, 'test-session', now() + interval '1 day')`;
    await admin.end();
    const own = await ask(C.asst, units.curiaFin, "Travel letter");
    const handling = await ask(U.finSJ, units.curiaFin, "New hymn books");
    await as(U.hodFinance);
    expect((await req.assignRequest(handling, undefined, form({ userId: C.asst })))?.ok).toBeTruthy();

    await as(C.officer);
    expect((await clergy.reportDeath(C.asstPerson, undefined, form({ diedOn: "2999-01-01" })))?.error).toMatch(/future/);
    expect((await clergy.reportDeath(C.asstPerson, undefined, form({ diedOn: "2026-11-14" })))?.ok).toBeTruthy();
    expect((await clergy.confirmDeath(C.asstPerson, undefined, form()))?.error).toBeTruthy();
    const state = () => inT(async (tx) => (await tx<{ person: string; login: string }[]>`SELECT p.status AS person, u.status AS login FROM persons p JOIN users u ON u.person_id = p.id WHERE p.id = ${C.asstPerson}`)[0]);
    expect(await state()).toEqual({ person: "active", login: "active" });

    const bishop = await as(C.bishop);
    expect(await clergy.confirmDeath(C.asstPerson, undefined, form())).toMatchObject({ ok: expect.stringMatching(/Confirmed/) });
    expect(await state()).toEqual({ person: "deceased", login: "disabled" });
    const closure = (await inT((tx) => deathOf(tx, C.asstPerson)))!.closure!;
    expect(closure.done.join("; ")).toMatch(/Login closed.*assistant priest.*KDJ 640P.*2 monthly allowances.*1 service request/s);
    expect(closure.todo.some((t) => t.href === `/requests/service/${own}`)).toBe(true);

    const [left] = await inT((tx) => tx<{ sessions: number; roles: number; offices: number; cars: number }[]>`
      SELECT (SELECT count(*)::int FROM sessions WHERE user_id = ${C.asst} AND revoked_at IS NULL) AS sessions,
             (SELECT count(*)::int FROM role_assignments WHERE user_id = ${C.asst} AND (valid_to IS NULL OR valid_to > now())) AS roles,
             (SELECT count(*)::int FROM appointments WHERE person_id = ${C.asstPerson} AND valid_to IS NULL) AS offices,
             (SELECT count(*)::int FROM vehicle_custodians WHERE person_id = ${C.asstPerson} AND valid_to IS NULL) AS cars`);
    expect(left).toEqual({ sessions: 0, roles: 0, offices: 0, cars: 0 });
    // The month of death is the last one listed for HR.
    const paid = async (month: string) => (await inT((tx) => listAllowances(tx, bishop, { month }))).filter((a) => a.person_id === C.asstPerson).length;
    expect([await paid("2026-11"), await paid("2026-12")]).toEqual([2, 0]);
    expect(await get(U.hodFinance, handling)).toMatchObject({ status: "received", assigned_to: null });
    expect((await inT((tx) => listClergy(tx, bishop, "2026-12-23", C.asstPerson)))[0]).toMatchObject({ status: "deceased", monthly_minor: "0" });

    await as(C.officer);
    expect((await clergy.changeStatus(C.asstPerson, undefined, form({ status: "ministry", from: "2026-12-01" })))?.error).toMatch(/deceased/);
    expect((await clergy.reportDeath(C.asstPerson, undefined, form({ diedOn: "2026-11-14" })))?.error).toMatch(/deceased/);
    await expect(inT((tx) => tx`UPDATE clergy_deaths SET note = 'edit' WHERE person_id = ${C.asstPerson}`)).rejects.toThrow(/cannot change/);
  });

  it("a wrong report is cancelled without touching anything", async () => {
    await as(C.officer);
    await clergy.reportDeath(C.ppPerson, undefined, form({ diedOn: "2026-12-01" }));
    expect((await clergy.cancelDeathReport(C.ppPerson, undefined, form({ reason: "Mistaken identity" })))?.ok).toBeTruthy();
    expect(await inT((tx) => deathOf(tx, C.ppPerson))).toBeNull();
    expect((await clergy.reportDeath(C.ppPerson, undefined, form({ diedOn: "2026-12-02" })))?.ok).toBeTruthy();
  });
});
