import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant } from "@/lib/db";
import { collectionRecords, confirmed, expenseJournals, openRequests, overviewDates, overviewTotals } from "@/lib/dashboard-overview";
import { loadPrincipal } from "@/lib/rbac/authz";
import { kpiGroups, kpiRecords, kpiTotals } from "@/lib/dashboard-kpis";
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
      const totals = await overviewTotals(tx, p, b.day);
      const batches = await tx<{ amount: string; status: string }[]>`
        SELECT amount::text, status
          FROM (${collectionRecords(tx, p, b.day, overviewDates(b.day).month, confirmed)}) b`;
      const month = totals.months.find((r) => r.month === b.day.slice(0, 7));
      expect(batches.map((row) => row.status).sort()).toEqual(["posted", "verified"]);
      expect(month).toMatchObject({ amount: "8795000", posted: "3280000" });
      expect(totals.categories.reduce((sum, row) => sum + BigInt(row.amount), 0n)).toBe(8795000n);
    });
  });

  it("links named open requests and posted expenses and excludes records outside source permissions", async () => {
    await withTenant({ tenantId: diocese.id }, async (tx) => {
      const p = await loadPrincipal(tx, diocese.id, diocese.users.finSJ);
      const [period] = await tx<{ end: string }[]>`
        SELECT p.end_date::text AS end FROM expense_budgets b JOIN accounting_periods p ON p.id = b.period_id`;
      const totals = await overviewTotals(tx, p, period.end);
      expect(totals.requests).toEqual({ amount: "1200000", count: 1 });
      const [request] = await tx`SELECT * FROM (${openRequests(tx, p)}) r`;
      expect(request).toMatchObject({ label: "Water pump electricity top-up", owner: "Grace Achieng" });
      const entries = await tx<{ amount: string; memo: string }[]>`
        SELECT amount::text, memo FROM (${expenseJournals(tx, p, period.end, overviewDates(period.end).month)}) j`;
      expect(entries).toContainEqual({ amount: "2284000", memo: "KPLC and water bills paid" });
      expect(entries.reduce((sum, row) => sum + BigInt(row.amount), 0n)).toBe(BigInt(totals.expenses.amount));

      const kambi = await loadPrincipal(tx, diocese.id, diocese.users.kambi);
      const limited = await overviewTotals(tx, kambi, period.end);
      expect(limited.expenses.count).toBe(0);
      expect(limited.requests.count).toBe(0);
      expect(limited.submissions.map((row) => row.unit_id)).toEqual([diocese.units.kambi]);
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
});
