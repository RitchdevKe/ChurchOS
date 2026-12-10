import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant } from "@/lib/db";
import { collectionRecords, confirmed, expenseJournals, openRequests, overviewDates, overviewTotals } from "@/lib/dashboard-overview";
import { loadPrincipal } from "@/lib/rbac/authz";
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
});
