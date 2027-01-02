import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant } from "@/lib/db";
import { collectionRecords, confirmed, expenseJournals, openRequests, overviewDates } from "@/lib/dashboard-overview";
import { HORIZON, pulse } from "@/lib/dashboard-pulse";
import { addDays } from "@/lib/finance/calc";
import { loadPrincipal } from "@/lib/rbac/authz";
import { kpiGroups, kpiRecords, kpiTotals } from "@/lib/dashboard-kpis";
import { readQueue } from "@/lib/dashboard-queues";
import { todayIn } from "@/lib/fleet/queries";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let diocese: SeedResult["tenants"][string];

beforeAll(async () => { diocese = (await freshDatabase()).tenants.mwangaza; });
afterAll(async () => { await closeSql(); });

describe("live Overview and source records", () => {
  it("reconciles category lines, confirmed batches and the posted subset in the collection month", async () => {
    await withTenant({ tenantId: diocese.id }, async (tx) => {
      const p = await loadPrincipal(tx, diocese.id, diocese.users.dfa);
      const [b] = await tx<{ day: string }[]>`
        SELECT (date_trunc('month', collection_date) + interval '1 month - 1 day')::date::text AS day
          FROM collection_batches WHERE status = 'posted' LIMIT 1`;
      const d = await pulse(tx, p, b.day), from = addDays(b.day, 1 - HORIZON);
      const batches = await tx<{ amount: string; status: string }[]>`
        SELECT amount::text, status
          FROM (${collectionRecords(tx, p, b.day, from, confirmed)}) b`;
      expect(batches.map((row) => row.status).sort()).toEqual(["posted", "verified"]);
      const sum = batches.reduce((a, row) => a + BigInt(row.amount), 0n);
      expect(sum).toBe(8795000n);
      expect(d.collections!.now).toBe(sum);
      expect(d.collections!.categories.reduce((a, row) => a + row.amount, 0n)).toBe(sum);
      // A month later it is the amount to compare with: nothing empties on the 1st.
      const later = await pulse(tx, p, addDays(b.day, HORIZON));
      expect(later.collections).toMatchObject({ now: 0n, before: sum });
    });
  });

  it("links named open requests and posted expenses and excludes records outside source permissions", async () => {
    await withTenant({ tenantId: diocese.id }, async (tx) => {
      const p = await loadPrincipal(tx, diocese.id, diocese.users.finSJ);
      const [period] = await tx<{ end: string }[]>`
        SELECT p.end_date::text AS end FROM expense_budgets b JOIN accounting_periods p ON p.id = b.period_id`;
      const d = await pulse(tx, p, period.end);
      const requests = await tx`SELECT * FROM (${openRequests(tx, p)}) r`, [request] = requests;
      expect(requests).toHaveLength(1);
      expect(request).toMatchObject({ label: "Water pump electricity top-up", owner: "Grace Achieng" });
      const entries = await tx<{ amount: string; memo: string }[]>`
        SELECT amount::text, memo FROM (${expenseJournals(tx, p, period.end, overviewDates(period.end).month)}) j`;
      expect(entries).toContainEqual({ amount: "2284000", memo: "KPLC and water bills paid" });
      expect(entries.reduce((sum, row) => sum + BigInt(row.amount), 0n)).toBe(d.flow!.at(-1)!.expense);
      expect(d.flow).toHaveLength(6);

      const kambi = await loadPrincipal(tx, diocese.id, diocese.users.kambi);
      const limited = await pulse(tx, kambi, period.end);
      expect(limited).toMatchObject({ cash: null, flow: null, receivable: null, payable: null, clergy: null });
      expect(limited.collections!.submissions.map((row) => row.unit_id)).toEqual([diocese.units.kambi]);
    });
  });

  it("reconciles both KPI tabs with their drill-down records and keeps operational data scoped", async () => {
    const timezone = "Africa/Nairobi";
    const today = todayIn(timezone);
    await withTenant({ tenantId: diocese.id }, async (tx) => {
      const admin = await loadPrincipal(tx, diocese.id, diocese.users.dfa);
      const [financial, operational] = await Promise.all([
        kpiTotals(tx, admin, "financial", today, timezone),
        kpiTotals(tx, admin, "operational", today, timezone),
      ]);
      expect(financial).toHaveLength(kpiGroups.financial.length);
      expect(operational).toHaveLength(kpiGroups.operational.length);
      expect(financial.find((kpi) => kpi.key === "budget-balance")).toMatchObject({ count: 1, amount: "2516000" });
      expect(operational.find((kpi) => kpi.key === "active-vehicles")!.count).toBeGreaterThan(0);
      for (const entry of [...financial, ...operational]) {
        const rows = await tx<{ amount: string | null; href: string | null }[]>`
          SELECT amount::text, href FROM (${kpiRecords(tx, admin, entry.key, today, timezone)}) src`;
        expect(rows).toHaveLength(entry.count);
        expect(rows.reduce((sum, row) => sum + BigInt(row.amount ?? 0), 0n).toString()).toBe(entry.amount);
        if (entry.key !== "submission-gaps") expect(rows.every((row) => row.href?.startsWith("/"))).toBe(true);
      }
      const parish = await loadPrincipal(tx, diocese.id, diocese.users.kambi);
      const restricted = await kpiTotals(tx, parish, "operational", today, timezone);
      expect(restricted.map((item) => item.key)).toEqual(["collection-queue", "submission-gaps"]);
      const batches = await tx<{ unit: string }[]>`
        SELECT unit FROM (${kpiRecords(tx, parish, "collection-queue", today, timezone)}) b`;
      expect(batches.length).toBeGreaterThan(0);
      expect(batches.every((batch) => batch.unit === "Kambi Outstation")).toBe(true);
    });
  });

  it("lists only unresolved collection work, with scoped source links and stable filter counts", async () => {
    const today = todayIn("Africa/Nairobi");
    await withTenant({ tenantId: diocese.id }, async (tx) => {
      const admin = await loadPrincipal(tx, diocese.id, diocese.users.dfa);
      const all = await readQueue(tx, admin, "verification", today, null, 1);
      expect(all.counts).toMatchObject({ submitted: 1, returned: 1 });
      expect(all.counts.verified).toBeGreaterThan(0);
      expect(all.rows).toHaveLength(Object.values(all.counts).reduce((sum, count) => sum + count, 0));
      expect(all.rows.every((row) => row.owner && row.href === `/finance/collections/${row.id}`)).toBe(true);
      const returned = await readQueue(tx, admin, "verification", today, "returned", 1);
      expect(returned.counts).toEqual(all.counts);
      expect(returned.rows.map((row) => row.stage)).toEqual(["returned"]);
      expect((await readQueue(tx, admin, "verification", today, null, 2)).rows).toEqual([]);
      const officer = await loadPrincipal(tx, diocese.id, diocese.users.kambi);
      const local = await readQueue(tx, officer, "verification", today, null, 1);
      expect(local.rows.length).toBeGreaterThan(0);
      expect(local.rows.every((row) => row.unit === "Kambi Outstation")).toBe(true);
    });
  });

  it("links unresolved approvals and excludes rows when their source permission is missing", async () => {
    const today = todayIn("Africa/Nairobi");
    await withTenant({ tenantId: diocese.id }, async (tx) => {
      const admin = await loadPrincipal(tx, diocese.id, diocese.users.dfa);
      const [draft] = await tx<{ id: string }[]>`
        INSERT INTO expense_budgets (tenant_id, financial_entity_id, period_id, fund_id, account_id, limit_minor, owner_id)
        SELECT b.tenant_id, b.financial_entity_id, b.period_id, b.fund_id, a.id, 4500000, b.owner_id
          FROM expense_budgets b JOIN ledger_accounts a ON a.financial_entity_id = b.financial_entity_id AND a.code = '5010'
        RETURNING id`;
      const all = await readQueue(tx, admin, "approvals", today, null, 1);
      expect(all.counts).toMatchObject({ journal: 2, budget: 1 });
      expect(all.rows.filter((row) => row.stage === "journal").every((row) => row.href === `/accounting/journals/${row.id}`)).toBe(true);
      const [budget] = (await readQueue(tx, admin, "approvals", today, "budget", 1)).rows;
      expect(budget).toMatchObject({ id: draft.id, owner: "Grace Achieng", amount: "4500000" });
      expect(budget.href).toMatch(new RegExp(`/finance/budgets\\?fe=.*#budget-${draft.id}$`));
      const officer = await loadPrincipal(tx, diocese.id, diocese.users.kambi);
      expect(await readQueue(tx, officer, "approvals", today, null, 1)).toEqual({ counts: {}, rows: [] });
      const noHealth = { ...admin, grants: admin.grants.filter((g) => g.permission !== "welfare.health.view") };
      const welfare = await readQueue(tx, noHealth, "approvals", today, "welfare", 1);
      expect(welfare.rows.some((row) => row.detail === "Health expense")).toBe(false);
    });
  });

  it("shows cash as the books have it, and only what each person may see", async () => {
    const today = todayIn("Africa/Nairobi");
    await withTenant({ tenantId: diocese.id }, async (tx) => {
      const p = await loadPrincipal(tx, diocese.id, diocese.users.dfa), d = await pulse(tx, p, today);
      const [ledger] = await tx<{ v: string }[]>`SELECT sum(l.debit_minor - l.credit_minor)::text AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE j.status = 'posted' AND a.subtype IN ('bank','cash','mobile_money') AND j.journal_date <= ${today}::date`;
      expect(d.cash!.now).toBe(BigInt(ledger.v));
      const days = d.upcoming.map((u) => u.date);
      expect(days).toEqual([...days].sort());
      expect(days.every((x) => x >= today && x <= addDays(today, HORIZON))).toBe(true);
      const urgent = d.attention.map((a) => a.urgent);
      expect(urgent).toEqual([...urgent].sort((a, b) => Number(b) - Number(a)));
      const noCover = { ...p, grants: p.grants.filter((g) => g.permission !== "fleet.insurance.view") }, e = await pulse(tx, noCover, today);
      expect(e.fleet!.covered).toBeNull();
      expect([...e.attention, ...e.upcoming].some((x) => x.key === "uninsured" || x.key.startsWith("policy-"))).toBe(false);
      const none = await pulse(tx, { ...p, grants: p.grants.filter((g) => g.permission === "dashboard.dashboard.view") }, today);
      expect(none).toMatchObject({ cash: null, flow: null, collections: null, receivable: null, payable: null, clergy: null, fleet: null, attention: [], upcoming: [] });
    });
  });

  it("warns about lapsed insurance, late vehicles and books with no open month", async () => {
    await withTenant({ tenantId: diocese.id }, async (tx) => {
      const p = await loadPrincipal(tx, diocese.id, diocese.users.dfa);
      // Five years on, every policy has lapsed and no month is open.
      const far = `${Number(todayIn("Africa/Nairobi").slice(0, 4)) + 5}-06-15`, d = await pulse(tx, p, far, new Date(`${far}T09:00:00Z`));
      const uninsured = d.attention.find((a) => a.key === "uninsured")!;
      expect(uninsured).toMatchObject({ urgent: true, href: "/fleet/insurance" });
      expect(d.fleet!.covered).toBe(0);
      expect(d.attention.filter((a) => a.area === "books")).toHaveLength(2);
      expect(d.fleet!.trips.every((t) => t.late)).toBe(true);
      expect(d.attention.some((a) => a.key === "late")).toBe(d.fleet!.trips.length > 0);
    });
  });
});
