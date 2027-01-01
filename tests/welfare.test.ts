/**
 * Welfare: education (studies, scholarships, reports) and health insurance (schemes, cover, bills).
 * Pure helpers, who may do what, scoped queries, and the database rules for welfare expenses
 * (maker-checker, separate payer, state machine, frozen details) and cover history.
 * Runs as the restricted app role, so row-level security applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { coverRegister, listExpenses, listReports, listStudies } from "@/lib/welfare/queries";
import { approvalLimit, money, parseRate, reportState, toKesMinor } from "@/lib/welfare/catalog";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let P: Record<string, string>;
let S: Record<string, string>;
let dio: string;
let curia: string;

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  U = data.tenants.mwangaza.users;
  dio = data.tenants.mwangaza.units.dio;
  curia = data.tenants.mwangaza.fes.curia;
  await withTenant({ tenantId: T }, async (tx) => {
    P = Object.fromEntries((await tx<{ id: string; full_name: string }[]>`SELECT id, full_name FROM persons`).map((p) => [p.full_name, p.id]));
    S = Object.fromEntries((await tx<{ id: string; name: string }[]>`
      SELECT s.id, p.full_name AS name FROM study_programmes s JOIN persons p ON p.id = s.person_id WHERE s.status <> 'completed'`).map((s) => [s.name, s.id]));
  });
});
afterAll(async () => { await closeSql(); });

const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const principal = (u: string) => inT((tx) => loadPrincipal(tx, T, u));
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const year = today.slice(0, 4);

async function newExpense(tx: Tx, o: { amt?: number; by?: string; cur?: string; fx?: string; programme?: string; person?: string; paidBy?: string } = {}) {
  const [r] = await tx<{ id: string }[]>`
    INSERT INTO welfare_expenses (tenant_id, party_id, number, domain, category, person_id, programme_id, org_unit_id, financial_entity_id, description, payee,
                                  incurred_on, currency, amount_minor, fx_rate, paid_by, status, requested_by)
    VALUES (${T}, (SELECT party_id FROM study_programmes ORDER BY id LIMIT 1), ${"W-" + Math.random().toString(36).slice(2, 10)}, 'education', 'tuition', ${o.person ?? P["Brian Mwangi"]},
            ${o.programme ?? S["Brian Mwangi"]}, ${dio}, ${curia}, 'Test fees', 'Test seminary', ${today}, ${o.cur ?? "KES"},
            ${String((o.amt ?? 10_000) * 100)}, ${o.fx ?? "1"}, ${o.paidBy ?? "diocese"}, ${(o.paidBy ?? "diocese") === "diocese" ? "requested" : "recorded"},
            ${o.by ?? U.welfare}) RETURNING id`;
  return r.id;
}

// ---------------------------------------------------------------------------
describe("helpers (pure)", () => {
  it("formats money in any currency from minor units", () => {
    expect(money("12345", "EUR")).toBe("EUR 123.45");
    expect(money(64_000_000n)).toBe("KES 640,000.00");
    expect(money(null)).toBe("-");
  });
  it("parses exchange rates and converts to KES like the database", () => {
    expect(parseRate("149.85")).toBe("149.85");
    expect(parseRate("0")).toBeNull();
    expect(parseRate("1.1234567")).toBeNull();
    expect(toKesMinor(65_000n, "149.85")).toBe(9_740_250n);
    expect(toKesMinor(1n, "0.5")).toBe(1n); // half rounds up, as round() does
  });
  it("reads report states", () => {
    expect(reportState("2026-06-10", "2026-06-01", null).label).toBe("Overdue");
    expect(reportState("2026-06-10", "2026-06-20", null).label).toBe("Due soon");
    expect(reportState("2026-06-10", "2026-09-20", null).label).toBe("Due later");
    expect(reportState("2026-06-10", "2026-06-01", "2026-06-02").label).toBe("Received");
  });
  it("finds the approval limit that applies: none beats any limit; books-scoped grants count", () => {
    const g = (scopeType: string, limit: string | null, units: string[] = [], fe: string | null = null) =>
      ({ permission: "welfare.expense.approve", scopeType, coveredOrgUnits: new Set(units), scopeFinancialEntityId: fe, approvalLimitMinor: limit });
    expect(approvalLimit([g("tenant", "50000000")], "welfare.expense.approve", { orgUnitId: "u" })).toBe(50_000_000n);
    expect(approvalLimit([g("tenant", "100"), g("org_unit", null, ["u"])], "welfare.expense.approve", { orgUnitId: "u" })).toBeNull();
    expect(approvalLimit([g("org_unit", null, ["x"])], "welfare.expense.approve", { orgUnitId: "u" })).toBeUndefined();
    expect(approvalLimit([g("financial_entity", "700", [], "fe1")], "welfare.expense.approve", { orgUnitId: "u", financialEntityId: "fe1" })).toBe(700n);
  });
});

// ---------------------------------------------------------------------------
describe("who may do what", () => {
  it("the Clergy Welfare Officer keeps records and requests, but neither approves nor pays", async () => {
    const p = await principal(U.welfare);
    expect(can(p, "welfare.study.create", { orgUnitId: dio })).toBe(true);
    expect(can(p, "welfare.expense.create", { orgUnitId: dio })).toBe(true);
    expect(can(p, "welfare.health.create")).toBe(true);
    expect(can(p, "welfare.expense.approve")).toBe(false);
    expect(can(p, "welfare.expense.pay")).toBe(false);
  });
  it("the Financial Administrator oversees and approves up to the limit; the Bishop has no limit", async () => {
    const dfa = await principal(U.dfa);
    expect(can(dfa, "welfare.study.view", { orgUnitId: dio })).toBe(true);
    expect(can(dfa, "welfare.health.view")).toBe(true);
    expect(approvalLimit(dfa.grants, "welfare.expense.approve", { orgUnitId: dio })).toBe(50_000_000n);
    expect(can(dfa, "welfare.expense.pay")).toBe(false);
    const bishop = await principal(U.bishop);
    expect(approvalLimit(bishop.grants, "welfare.expense.approve", { orgUnitId: dio })).toBeNull();
  });
  it("the diocesan accountant pays from the Curia books", async () => {
    const acc = await principal(U.accountant);
    expect(can(acc, "welfare.expense.pay", { orgUnitId: dio, financialEntityId: curia })).toBe(true);
    expect(can(acc, "welfare.expense.approve")).toBe(false);
  });
  it("parish roles and the system administrator see no welfare records", async () => {
    for (const u of [U.priestSJ, U.finSJ, U.admin, U.fleet]) {
      const p = await principal(u);
      expect(p.grants.some((g) => g.permission.startsWith("welfare."))).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
describe("scoped views", () => {
  it("lists studies with this year's spending, overdue reports and cover", async () => {
    const p = await principal(U.dfa);
    const rows = await inT((tx) => listStudies(tx, p, { year, today }));
    expect(rows.filter((r) => ["active", "planned"].includes(r.status))).toHaveLength(5);
    expect(rows.some((r) => r.status === "completed")).toBe(true);
    const anthony = rows.find((r) => r.student === "Anthony Waweru")!;
    expect(anthony.funding).toBe("mixed");
    expect(anthony.reports_overdue).toBe(1);
    expect(anthony.covered).toBe(false);
    // His upkeep was paid a few weeks ago, which in January is last year.
    const before = await inT((tx) => listStudies(tx, p, { year: String(Number(year) - 1), today }));
    const spent = [rows, before].map((x) => BigInt(x.find((r) => r.student === "Francis Kamau")!.spent_year_kes_minor));
    expect(spent[0] + spent[1]).toBeGreaterThan(0n);
  });
  it("the accountant, scoped to the Curia books, sees the Diocese's students; a parish priest sees none", async () => {
    const acc = await principal(U.accountant);
    expect((await inT((tx) => listStudies(tx, acc, { year, today, open: true })))).toHaveLength(5);
    const priest = await principal(U.priestSJ);
    expect(await inT((tx) => listStudies(tx, priest, { year, today }))).toHaveLength(0);
    expect(await inT((tx) => listExpenses(tx, priest, {}))).toHaveLength(0);
    expect(await inT((tx) => listReports(tx, priest, {}))).toHaveLength(0);
  });
  it("medical bills need health view: study view alone shows education expenses only", async () => {
    const p = await principal(U.dfa);
    const studyOnly = { ...p, grants: p.grants.filter((g) => g.permission === "welfare.study.view") };
    const all = await inT((tx) => listExpenses(tx, p, {}));
    expect(all.some((e) => e.domain === "health")).toBe(true);
    const rows = await inT((tx) => listExpenses(tx, studyOnly, {}));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((e) => e.domain === "education")).toBe(true);
  });
  it("the cover register lists active clergy and seminarians, gaps included, never the deceased", async () => {
    const reg = await inT((tx) => coverRegister(tx, today));
    const byName = Object.fromEntries(reg.map((x) => [x.name, x]));
    expect(byName["Anthony Waweru"].covers).toHaveLength(0);
    expect(byName["Anthony Waweru"].abroad).toBe(true);
    expect(byName["Brian Mwangi"].group).toBe("seminarian");
    expect(byName["Francis Kamau"].covers.some((c) => c.scheme_kind === "overseas_cover")).toBe(true);
    expect(byName["Thomas Gikonyo"]).toBeUndefined();
    expect(byName["Agnes Wanjiru"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
/** Runs `fn` in its own transaction and expects the database to refuse it. */
const fails = (re: RegExp | undefined, fn: (tx: Tx) => Promise<unknown>) => expect(inT(fn)).rejects.toThrow(re);
const requested = (o: Parameters<typeof newExpense>[1] = {}) => inT((tx) => newExpense(tx, o));
const approved = async () => {
  const id = await requested();
  await inT((tx) => tx`UPDATE welfare_expenses SET status = 'approved', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${id}`);
  return id;
};

describe("database rules for welfare expenses", () => {
  it("stores the KES amount from the bill's currency and rate", async () => {
    const id = await requested({ amt: 650, cur: "EUR", fx: "149.85", programme: S["Francis Kamau"], person: P["Francis Kamau"] });
    const [e] = await inT((tx) => tx<{ k: string }[]>`SELECT amount_kes_minor::text AS k FROM welfare_expenses WHERE id = ${id}`);
    expect(BigInt(e.k)).toBe(toKesMinor(65_000n, "149.85"));
  });
  it("the requester cannot approve; the requester and approver cannot record the payment", async () => {
    const id = await requested();
    await fails(/maker_checker/, (tx) => tx`UPDATE welfare_expenses SET status = 'approved', decided_by = ${U.welfare}, decided_at = now() WHERE id = ${id}`);
    const ok = await approved();
    await fails(/payer_separate/, (tx) => tx`UPDATE welfare_expenses SET status = 'paid', paid_by_user = ${U.dfa}, paid_at = now(), payment_method = 'cash', payment_ref = 'R-001' WHERE id = ${ok}`);
    await fails(/payer_separate/, (tx) => tx`UPDATE welfare_expenses SET status = 'paid', paid_by_user = ${U.welfare}, paid_at = now(), payment_method = 'cash', payment_ref = 'R-001' WHERE id = ${ok}`);
  });
  it("follows requested -> approved -> paid, needs a reference to be paid, and then is closed", async () => {
    const id = await requested();
    await fails(/cannot go from requested to paid/, (tx) => tx`UPDATE welfare_expenses SET status = 'paid', paid_by_user = ${U.accountant}, paid_at = now(), payment_method = 'cash', payment_ref = 'R-1', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${id}`);
    const ok = await approved();
    await fails(undefined, (tx) => tx`UPDATE welfare_expenses SET status = 'paid', paid_by_user = ${U.accountant}, paid_at = now(), payment_method = 'cash' WHERE id = ${ok}`);
    await inT((tx) => tx`UPDATE welfare_expenses SET status = 'paid', paid_by_user = ${U.accountant}, paid_at = now(), payment_method = 'bank_transfer', payment_ref = 'FT-9' WHERE id = ${ok}`);
    await fails(/paid welfare expense cannot change/, (tx) => tx`UPDATE welfare_expenses SET status = 'cancelled', cancelled_by = ${U.dfa}, cancelled_at = now() WHERE id = ${ok}`);
  });
  it("details are fixed once requested, a rejection needs a reason, and nothing is deleted", async () => {
    const id = await requested();
    await fails(/details are fixed/, (tx) => tx`UPDATE welfare_expenses SET amount_minor = 1 WHERE id = ${id}`);
    await fails(undefined, (tx) => tx`UPDATE welfare_expenses SET status = 'rejected', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${id}`);
    await fails(undefined, (tx) => tx`DELETE FROM welfare_expenses WHERE id = ${id}`);
  });
  it("an education expense is for the programme's student; expenses paid by others are only recorded", async () => {
    await fails(/student of that programme/, (tx) => newExpense(tx, { person: P["Kevin Otieno"], programme: S["Brian Mwangi"] }));
    const id = await requested({ paidBy: "sponsor", programme: S["Anthony Waweru"], person: P["Anthony Waweru"] });
    const [e] = await inT((tx) => tx<{ status: string }[]>`SELECT status FROM welfare_expenses WHERE id = ${id}`);
    expect(e.status).toBe("recorded");
    await fails(/recorded welfare expense cannot change/, (tx) => tx`UPDATE welfare_expenses SET status = 'cancelled', cancelled_by = ${U.dfa}, cancelled_at = now() WHERE id = ${id}`);
  });
  it("expense history is append-only", async () => {
    await fails(/append-only/, (tx) => tx`UPDATE welfare_expense_events SET note = 'x' WHERE id = (SELECT min(id) FROM welfare_expense_events)`);
  });
});

// ---------------------------------------------------------------------------
describe("database rules for studies and cover", () => {
  it("one open programme per person; a scholarship names its sponsor", async () => {
    await fails(/one_open/, (tx) => tx`INSERT INTO study_programmes (tenant_id, party_id, person_id, student_type, org_unit_id, institution_name, level, field, start_on, expected_end_on, funding)
      VALUES (${T}, (SELECT party_id FROM study_programmes ORDER BY id LIMIT 1), ${P["Brian Mwangi"]}, 'seminarian', ${dio}, 'Another seminary', 'theology', 'Theology', ${today}, '2030-06-30', 'diocese')`);
    await fails(/sponsor/, (tx) => tx`INSERT INTO study_programmes (tenant_id, party_id, person_id, student_type, org_unit_id, institution_name, level, field, start_on, expected_end_on, funding)
      VALUES (${T}, (SELECT party_id FROM study_programmes ORDER BY id LIMIT 1), ${P["John Mutua"]}, 'priest', ${dio}, 'A university', 'masters', 'Theology', ${today}, '2030-06-30', 'external')`);
  });
  it("a received report cannot change; reports are only marked received", async () => {
    const [r] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM study_reports WHERE submitted_on IS NOT NULL LIMIT 1`);
    await fails(/cannot change/, (tx) => tx`UPDATE study_reports SET note = 'edited' WHERE id = ${r.id}`);
    const [open] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM study_reports WHERE submitted_on IS NULL LIMIT 1`);
    await fails(/only be marked as received/, (tx) => tx`UPDATE study_reports SET due_on = due_on + 30 WHERE id = ${open.id}`);
  });
  it("cover never overlaps for the same scheme and is only ended, never rewritten", async () => {
    const [c] = await inT((tx) => tx<{ id: string; scheme_id: string; person_id: string }[]>`
      SELECT id, scheme_id, person_id FROM medical_cover WHERE valid_to IS NULL AND person_id = ${P["Kevin Otieno"]} LIMIT 1`);
    await fails(/overlap/, (tx) => tx`INSERT INTO medical_cover (tenant_id, scheme_id, person_id, valid_from) VALUES (${T}, ${c.scheme_id}, ${c.person_id}, ${today})`);
    await fails(/immutable/, (tx) => tx`UPDATE medical_cover SET member_no = 'X' WHERE id = ${c.id}`);
    await inT((tx) => tx`UPDATE medical_cover SET valid_to = greatest(valid_from, ${today}::date) + 1, end_reason = 'Test' WHERE id = ${c.id}`);
    await fails(/immutable/, (tx) => tx`UPDATE medical_cover SET valid_to = NULL, end_reason = NULL WHERE id = ${c.id}`);
  });
});

describe("tenant isolation", () => {
  it("another diocese sees no welfare records", async () => {
    const B = data.tenants.tumaini.id;
    const rows = await withTenant({ tenantId: B }, (tx) => tx`
      SELECT (SELECT count(*) FROM study_programmes)::int + (SELECT count(*) FROM welfare_expenses)::int
           + (SELECT count(*) FROM medical_cover)::int + (SELECT count(*) FROM medical_schemes)::int AS n`);
    expect(rows[0].n).toBe(0);
  });
});
