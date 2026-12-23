/**
 * Posting welfare payments and lease income to the books, and the parish financial administrator's
 * view of the parish's vehicles (including those its institutions hold).
 * Runs as the restricted app role, so row-level security applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { loadVehicles } from "@/lib/fleet/queries";
import { listLeases } from "@/lib/fleet/lease-queries";
import { leaseJournal, welfareJournal } from "@/lib/accounting/source-posting";
import { mappingsFor, postSourceJournal } from "@/lib/accounting/post-source";
import { accountsWithTotals } from "@/lib/accounting/queries";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let units: Record<string, string>;
let curia: string;

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  U = data.tenants.mwangaza.users;
  units = data.tenants.mwangaza.units;
  curia = data.tenants.mwangaza.fes.curia;
});
afterAll(async () => { await closeSql(); });

const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T, userId: U.accountant }, fn);
const fails = (re: RegExp, fn: (tx: Tx) => Promise<unknown>) => expect(inT(fn)).rejects.toThrow(re);
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const M = (key: string, accountId: string, fundId: string | null = null) => ({ key, accountId, fundId });

// ---------------------------------------------------------------------------
describe("journal builders (pure)", () => {
  it("welfare: debit the category, credit how it was paid, in KES", () => {
    const b = welfareJournal({ category: "tuition", categoryLabel: "Tuition", method: "international_wire", amountKes: 9_740_250n, person: "Fr. X", orgUnitId: "u" },
      [M("category:tuition", "EXP", "F1"), M("method:international_wire", "BANK")]);
    expect("lines" in b && b.lines.map((l) => [l.accountId, l.debit, l.credit, l.fundId])).toEqual([["EXP", 9_740_250n, 0n, "F1"], ["BANK", 0n, 9_740_250n, null]]);
    expect(welfareJournal({ category: "hospital", categoryLabel: "H", method: "cash", amountKes: 1n, person: "", orgUnitId: "u" }, [])).toEqual(
      { missing: ["category:hospital", "method:cash"] });
  });
  it("leasing: debit money in by method net of refunds, credit lessor income", () => {
    const maps = [M("method:mpesa", "MPESA"), M("method:cash", "CASH"), M("method:bank_transfer", "BANK"), M("method:cheque", "BANK"),
      M("income:association", "HELD", "CWA"), M("income:unit", "HIRE")];
    const b = leaseJournal({ lessorKind: "association", lessor: "CWA", amountDue: 1_200_000n, orgUnitId: "u", receipts: [
      { kind: "deposit", method: "mpesa", amount: 500_000n }, { kind: "payment", method: "bank_transfer", amount: 800_000n },
      { kind: "payment", method: "cheque", amount: 100_000n }, { kind: "refund", method: "cash", amount: 200_000n },
    ] }, maps);
    if (!("lines" in b)) throw new Error("expected lines");
    expect(b.lines.map((l) => [l.accountId, l.debit, l.credit, l.fundId])).toEqual([
      ["MPESA", 500_000n, 0n, null], ["BANK", 900_000n, 0n, null], ["CASH", 0n, 200_000n, null], ["HELD", 0n, 1_200_000n, "CWA"],
    ]);
    expect(b.lines.reduce((a, l) => a + l.debit - l.credit, 0n)).toBe(0n);
  });
  it("leasing: names what is unmapped, and refuses an unsettled lease", () => {
    expect(leaseJournal({ lessorKind: "unit", lessor: "D", amountDue: 100n, orgUnitId: "u", receipts: [{ kind: "payment", method: "cash", amount: 100n }] }, []))
      .toEqual({ missing: ["income:unit", "method:cash"] });
    expect(leaseJournal({ lessorKind: "unit", lessor: "D", amountDue: 100n, orgUnitId: "u", receipts: [{ kind: "payment", method: "cash", amount: 90n }] },
      [M("method:cash", "C"), M("income:unit", "I")])).toEqual({ missing: ["balance"] });
  });
});

describe("posting through the books", () => {
  it("the church chart has the new accounts and the demo books are mapped", async () => {
    const codes = await inT((tx) => tx<{ code: string }[]>`SELECT code FROM ledger_accounts WHERE financial_entity_id = ${curia} AND code IN ('2050','4065','5110','5120')`);
    expect(codes).toHaveLength(4);
    const welfare = await inT((tx) => mappingsFor(tx, curia, "welfare"));
    expect(welfare.map((m) => m.key)).toEqual(expect.arrayContaining(["category:tuition", "category:hospital", "method:international_wire"]));
  });
  it("posts the closed association lease to the Curia books, balanced, once", async () => {
    const [lease] = await inT((tx) => tx<{ id: string; org_unit_id: string; amount_due_minor: string }[]>`
      SELECT id, org_unit_id, amount_due_minor::text FROM vehicle_leases WHERE status = 'closed' AND lessor_kind = 'association' LIMIT 1`);
    const jId = await inT(async (tx) => {
      const receipts = await tx<{ kind: string; method: string; amount_minor: string }[]>`
        SELECT kind, method, amount_minor::text FROM vehicle_lease_receipts WHERE lease_id = ${lease.id} AND voided_at IS NULL`;
      const built = leaseJournal({ lessorKind: "association", lessor: "Diocesan CWA", amountDue: BigInt(lease.amount_due_minor), orgUnitId: lease.org_unit_id,
        receipts: receipts.map((r) => ({ kind: r.kind, method: r.method, amount: BigInt(r.amount_minor) })) }, await mappingsFor(tx, curia, "fleet_leasing"));
      if (!("lines" in built)) throw new Error(`missing ${built.missing}`);
      const j = await postSourceJournal(tx, { entityId: curia, entityName: "Curia", date: today, module: "fleet_leasing", recordId: lease.id,
        memo: "Test lease posting", evidence: null, lines: built.lines, userId: U.accountant });
      await tx`UPDATE vehicle_leases SET financial_entity_id = ${curia}, journal_id = ${j.id}, posted_at = now(), posted_by = ${U.accountant} WHERE id = ${lease.id}`;
      return j.id;
    });
    const lines = await inT((tx) => tx<{ code: string; debit: string; credit: string }[]>`
      SELECT a.code, l.debit_minor::text AS debit, l.credit_minor::text AS credit FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
       WHERE l.journal_id = ${jId} ORDER BY l.line_no`);
    expect(lines).toContainEqual({ code: "2050", debit: "0", credit: "1200000" });
    expect(lines.reduce((a, l) => a + BigInt(l.debit) - BigInt(l.credit), 0n)).toBe(0n);
    const [j] = await inT((tx) => tx<{ status: string; source_module: string }[]>`SELECT status, source_module FROM journals WHERE id = ${jId}`);
    expect(j).toEqual({ status: "posted", source_module: "fleet_leasing" });
    await fails(/closed lease cannot change; it is posted/, (tx) => tx`UPDATE vehicle_leases SET posted_at = now() WHERE id = ${lease.id}`);
  });
  it("a lease is posted only once closed", async () => {
    const [open] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM vehicle_leases WHERE status = 'active' LIMIT 1`);
    const [j] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM journals WHERE financial_entity_id = ${curia} AND status = 'posted' LIMIT 1`);
    await fails(/posted after it is closed/, (tx) => tx`UPDATE vehicle_leases SET financial_entity_id = ${curia}, journal_id = ${j.id}, posted_at = now(),
      posted_by = ${U.accountant} WHERE id = ${open.id}`);
  });
  it("a welfare expense is posted only once paid, then never changes", async () => {
    const [req] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM welfare_expenses WHERE status = 'requested' LIMIT 1`);
    const [paid] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM welfare_expenses WHERE status = 'paid' LIMIT 1`);
    const [j] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM journals WHERE financial_entity_id = ${curia} AND status = 'posted' LIMIT 1`);
    await fails(/posted after it is paid/, (tx) => tx`UPDATE welfare_expenses SET journal_id = ${j.id}, posted_at = now(), posted_by = ${U.accountant} WHERE id = ${req.id}`);
    await fails(/paid welfare expense cannot change/, (tx) => tx`UPDATE welfare_expenses SET payment_ref = 'CHANGED' WHERE id = ${paid.id}`);
    await fails(/it is posted/, (tx) => tx`UPDATE welfare_expenses SET posted_at = now() WHERE id = ${paid.id}`);
  });
  it("seeds paid Welfare expenses into the Curia trial balance with source and owner links", async () => {
    await inT(async (tx) => {
      const expenses = await tx<{ linked: boolean; amount: string; debit: string; credit: string }[]>`
        SELECT (j.id IS NOT NULL AND j.status = 'posted' AND j.source_record_id = w.id
          AND j.source_module = 'welfare' AND j.journal_date = (w.paid_at AT TIME ZONE 'Africa/Nairobi')::date
          AND j.created_by = w.posted_by AND w.posted_by IS NOT NULL AND count(l.id) = 2
          AND bool_and(l.org_unit_id = w.org_unit_id)) IS TRUE AS linked,
          w.amount_kes_minor::text AS amount, sum(l.debit_minor)::text AS debit, sum(l.credit_minor)::text AS credit
        FROM welfare_expenses w
        LEFT JOIN journals j ON j.id = w.journal_id AND j.tenant_id = w.tenant_id AND j.financial_entity_id = w.financial_entity_id
        LEFT JOIN journal_lines l ON l.journal_id = j.id
        WHERE w.status = 'paid' GROUP BY w.id, j.id`;
      expect(expenses.length).toBeGreaterThan(0);
      for (const expense of expenses) {
        expect(expense).toMatchObject({ linked: true, debit: expense.amount, credit: expense.amount });
      }
      const accounts = await accountsWithTotals(tx, curia, today);
      const sum = (field: "debit_minor" | "credit_minor") => accounts.reduce((total, a) => total + BigInt(a[field]), 0n);
      expect(sum("debit_minor")).toBe(sum("credit_minor"));
      const welfareDebits = accounts.filter((a) => a.code === "5110" || a.code === "5120").reduce((total, a) => total + BigInt(a.debit_minor), 0n);
      expect(welfareDebits).toBe(expenses.reduce((total, expense) => total + BigInt(expense.amount), 0n));
    });
  });
  it("seeds all collection categories with a named user in their own diocese", async () => {
    for (const tenant of Object.values(data.tenants)) {
      await withTenant({ tenantId: tenant.id }, async (tx) => {
        const rows = await tx<{ owned: boolean }[]>`
          SELECT u.id IS NOT NULL AND u.display_name <> '' AS owned
          FROM collection_categories c LEFT JOIN users u ON u.id = c.created_by AND u.tenant_id = c.tenant_id`;
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((row) => row.owned)).toBe(true);
      });
    }
  });
});

describe("access", () => {
  it("the parish financial administrator sees the parish's vehicles, including its school's bus, read only", async () => {
    const fin = await inT((tx) => loadPrincipal(tx, T, U.finSJ));
    expect(can(fin, "fleet.vehicle.view", { orgUnitId: units.stJoseph })).toBe(true);
    expect(can(fin, "fleet.vehicle.view", { orgUnitId: units.dio })).toBe(false);
    expect(can(fin, "fleet.tracking.view", { orgUnitId: units.stJoseph })).toBe(false);
    expect(can(fin, "fleet.vehicle.create", { orgUnitId: units.stJoseph })).toBe(false);
    const vs = await inT((tx) => loadVehicles(tx, fin, today));
    const regs = vs.map((v) => v.registration_no);
    expect(regs).toContain("KDC 410M"); // held by St. Joseph Comprehensive School
    expect(regs).not.toContain("KDA 552Q"); // diocesan CWA
    expect(vs.every((v) => v.lat === null)).toBe(true);
  });
  it("the diocesan accountant, scoped to the Curia books, sees the Curia's leases", async () => {
    const acc = await inT((tx) => loadPrincipal(tx, T, U.accountant));
    const leases = await inT((tx) => listLeases(tx, acc));
    expect(leases.length).toBeGreaterThanOrEqual(6);
    expect(leases.every((l) => l.org_unit_id === units.dio)).toBe(true);
  });
});
