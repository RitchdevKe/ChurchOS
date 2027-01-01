/** Income statement and balance sheet: right figures, always balanced, posted entries only, inside one set of books. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { accountsWithTotals, type Entity } from "@/lib/accounting/queries";
import { addMonths, balanceSheet, compareRange, defaultRange, incomeStatement, yearOf } from "@/lib/accounting/statements";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult, T: string, U: Record<string, string>, E: Entity;
beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id; U = data.tenants.mwangaza.users;
  [E] = await inT((tx) => tx<Entity[]>`SELECT id, name, code, reporting_org_unit_id, accounting_basis, fy_start_month FROM financial_entities WHERE id = ${data.tenants.mwangaza.fes.stJoseph}`);
});
afterAll(async () => { await closeSql(); });
const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);

// Two years no seed data touches.
const Y1 = 2031, Y2 = 2032;
async function year(tx: Tx, y: number) {
  for (let m = 1; m <= 12; m++) {
    const from = `${y}-${String(m).padStart(2, "0")}-01`;
    await tx`INSERT INTO accounting_periods (tenant_id, financial_entity_id, name, fiscal_year, start_date, end_date, created_by)
             VALUES (${T}, ${E.id}, ${`T${m}/${y}`}, ${y}, ${from}, (${from}::date + interval '1 month - 1 day')::date, ${U.accountsSJ})`;
  }
}
async function journal(tx: Tx, date: string, lines: [string, number, number][], post = true) {
  const [j] = await tx<{ id: string }[]>`INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, memo, status, created_by)
    VALUES (${T}, ${E.id}, ${date}, 'manual', 'Statement test', 'draft', ${U.accountsSJ}) RETURNING id`;
  for (const [i, [code, dr, cr]] of lines.entries())
    await tx`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor)
      SELECT ${T}, ${E.id}, ${j.id}, ${i + 1}, id, ${String(dr * 100)}, ${String(cr * 100)} FROM ledger_accounts WHERE financial_entity_id = ${E.id} AND code = ${code}`;
  if (!post) return;
  await tx`UPDATE journals SET status = 'submitted', submitted_by = ${U.accountsSJ}, submitted_at = now() WHERE id = ${j.id}`;
  await tx`UPDATE journals SET status = 'posted', posted_by = ${U.priestSJ}, posted_at = now(), number = ${`TST-${date}-${j.id.slice(0, 8)}`},
    period_id = (SELECT id FROM accounting_periods WHERE financial_entity_id = ${E.id} AND ${date}::date BETWEEN start_date AND end_date) WHERE id = ${j.id}`;
}
class Undo extends Error {}
/** Runs in a transaction that is always undone. */
const trial = (fn: (tx: Tx) => Promise<void>) => inT(async (tx) => { await fn(tx); throw new Undo(); }).catch((e) => { if (!(e instanceof Undo)) throw e; });

it("works out comparison dates", () => {
  expect(addMonths("2028-02-29", -12)).toBe("2027-02-28");
  expect(addMonths("2027-02-28", 12)).toBe("2028-02-29");
  expect(addMonths("2027-01-01", -1)).toBe("2026-12-01");
  expect(addMonths("2026-12-15", 2)).toBe("2027-02-15");
  expect(compareRange({ from: "2027-01-01", to: "2027-03-31" }, "previous")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
  expect(compareRange({ from: "2027-01-10", to: "2027-01-19" }, "previous")).toEqual({ from: "2026-12-31", to: "2027-01-09" });
  expect(compareRange({ from: "2027-01-01", to: "2027-03-31" }, "last_year")).toEqual({ from: "2026-01-01", to: "2026-03-31" });
  expect(compareRange({ from: "2027-01-01", to: "2027-03-31" }, "none")).toBeNull();
});

it("income statement: groups, comparison, drafts left out; balance sheet carries the surplus and balances", () => trial(async (tx) => {
  await year(tx, Y1); await year(tx, Y2);
  const opening = await balanceSheet(tx, E, `${Y1}-01-01`, null);
  await journal(tx, `${Y1}-05-10`, [["1020", 500, 0], ["4010", 0, 500]]);
  await journal(tx, `${Y2}-02-10`, [["1020", 1000, 0], ["4010", 0, 800], ["4060", 0, 200]]);
  await journal(tx, `${Y2}-03-10`, [["5050", 300, 0], ["2010", 0, 300]]);
  await journal(tx, `${Y2}-03-11`, [["5050", 999, 0], ["1020", 0, 999]], false);

  const range = { from: `${Y2}-01-01`, to: `${Y2}-12-31` };
  const s = await incomeStatement(tx, E.id, range, compareRange(range, "last_year"));
  expect(s.totalIncome).toEqual({ now: 100000n, before: 50000n });
  expect(s.totalExpense).toEqual({ now: 30000n, before: 0n });
  expect(s.surplus).toEqual({ now: 70000n, before: 50000n });
  expect(s.income.map((g) => g.label)).toEqual(["Offertory / collections", "Rental income"]);
  expect(s).toMatchObject({ unposted: 1, open: true, hasPrior: true });
  expect(s.funds.reduce((a, f) => a + f.income - f.expense, 0n)).toBe(70000n);

  const b = await balanceSheet(tx, E, `${Y2}-12-31`, `${Y1}-12-31`);
  expect(b.balanced).toBe(true);
  expect(b.totalAssets.now - opening.totalAssets.now).toBe(150000n);
  expect(b.totalAssets.before - opening.totalAssets.now).toBe(50000n);
  expect(b.totalLiabilities.now - opening.totalLiabilities.now).toBe(30000n);
  const line = (n: string) => b.funds.flatMap((g) => g.lines).find((l) => l.name.endsWith(n))!;
  expect(line("this year")).toMatchObject({ now: 70000n, before: 50000n });
  expect(line("earlier years").now - line("earlier years").before).toBe(50000n);
  expect(b.totalAssets.before).toBe(b.totalLiabilities.before + b.totalFunds.before);
}));

it("every seeded set of books balances on any date, and agrees with the trial balance", async () => {
  for (const tenant of Object.values(data.tenants)) await withTenant({ tenantId: tenant.id }, async (tx) => {
    const books = await tx<Entity[]>`SELECT id, name, code, reporting_org_unit_id, accounting_basis, fy_start_month FROM financial_entities`;
    const days = await tx<{ d: string }[]>`SELECT DISTINCT journal_date::text AS d FROM journals WHERE status = 'posted'`;
    for (const e of books) for (const { d } of days) {
      const b = await balanceSheet(tx, e, d, null);
      expect(b.balanced, `${e.name} ${d}`).toBe(true);
      const debit = (await accountsWithTotals(tx, e.id, d)).filter((r) => r.account_type === "asset").reduce((a, r) => a + BigInt(r.debit_minor) - BigInt(r.credit_minor), 0n);
      expect(b.totalAssets.now).toBe(debit);
    }
  });
});

it("finds the financial year, and falls back to the last year with entries", () => trial(async (tx) => {
  expect(await yearOf(tx, { id: E.id, fy_start_month: 7 }, `${Y1}-03-15`)).toEqual({ from: `${Y1 - 1}-07-01`, to: `${Y1}-06-30` });
  await year(tx, Y1);
  expect(await yearOf(tx, { id: E.id, fy_start_month: 7 }, `${Y1}-03-15`)).toEqual({ from: `${Y1}-01-01`, to: `${Y1}-12-31` });
  await journal(tx, `${Y1}-05-10`, [["1020", 500, 0], ["4010", 0, 500]]);
  expect(await defaultRange(tx, E, `${Y2}-01-01`)).toEqual({ from: `${Y1}-01-01`, to: `${Y1}-12-31` });
  expect(await defaultRange(tx, E, `${Y1}-06-01`)).toEqual({ from: `${Y1}-01-01`, to: `${Y1}-06-01` });
}));

it("another diocese's books show nothing", async () => {
  const s = await withTenant({ tenantId: data.tenants.tumaini.id }, (tx) => incomeStatement(tx, E.id, { from: "2020-01-01", to: "2040-12-31" }, null));
  expect(s).toMatchObject({ income: [], expense: [], funds: [], unposted: 0 });
});
