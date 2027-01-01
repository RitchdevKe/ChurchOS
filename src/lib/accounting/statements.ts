/**
 * Income statement and balance sheet for one set of books, straight from posted journals.
 * ASSUMPTION (decision D-07): groupings and wording are general-purpose, not a named accounting framework.
 * Income and expense accounts are not closed to the funds at year end, so the balance sheet works out
 * the surplus itself: this year's, and what earlier years left.
 */
import type { Tx } from "@/lib/db";
import { addDays, daysInclusive, isDate } from "@/lib/finance/calc";
import { normalBalance, subtypeLabel, type AccountType } from "./catalog";
import { accountsWithTotals, type AccountRow, type Entity } from "./queries";

export type Range = { from: string; to: string };
export type Line = { id: string | null; code: string; name: string; now: bigint; before: bigint };
export type Group = { label: string; lines: Line[]; now: bigint; before: bigint };
export type Compare = "last_year" | "previous" | "none";

// ---- Dates (pure) ---------------------------------------------------------
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const isMonthEnd = (d: string) => addDays(d, 1).endsWith("-01");
/** The same day `n` months away; a month's last day stays a last day. */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const end = monthEnd(y, m + n);
  return isMonthEnd(date) || d > Number(end.slice(8)) ? end : end.slice(0, 8) + date.slice(8);
}
export function compareRange(r: Range, how: Compare): Range | null {
  if (how === "none") return null;
  // A first day is never a month end, except that 1-day months do not exist, so both ends shift safely.
  if (how === "last_year") return { from: addMonths(r.from, -12), to: addMonths(r.to, -12) };
  if (r.from.endsWith("-01") && isMonthEnd(r.to)) {
    const months = (Number(r.to.slice(0, 4)) - Number(r.from.slice(0, 4))) * 12 + Number(r.to.slice(5, 7)) - Number(r.from.slice(5, 7)) + 1;
    return { from: addMonths(r.from, -months), to: addDays(r.from, -1) };
  }
  return { from: addDays(r.from, -daysInclusive(r.from, r.to)), to: addDays(r.from, -1) };
}

/** The financial year holding `date`: from the opened periods, or else the books' starting month. */
export async function yearOf(tx: Tx, e: Pick<Entity, "id" | "fy_start_month">, date: string): Promise<Range> {
  const [p] = await tx<{ from: string | null; to: string | null }[]>`
    SELECT min(start_date)::text AS from, max(end_date)::text AS to FROM accounting_periods
     WHERE financial_entity_id = ${e.id} AND fiscal_year = (SELECT fiscal_year FROM accounting_periods
           WHERE financial_entity_id = ${e.id} AND ${date}::date BETWEEN start_date AND end_date)`;
  if (p?.from && p.to) return { from: p.from, to: p.to };
  const start = e.fy_start_month ?? 1, y = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < start ? 1 : 0);
  const from = `${y}-${String(start).padStart(2, "0")}-01`;
  return { from, to: addDays(addMonths(from, 12), -1) };
}

/** This financial year so far; when nothing is posted in it yet, the last year that has entries. */
export async function defaultRange(tx: Tx, e: Entity, today: string): Promise<Range> {
  const year = await yearOf(tx, e, today);
  const [l] = await tx<{ d: string | null }[]>`
    SELECT max(journal_date)::text AS d FROM journals WHERE financial_entity_id = ${e.id} AND status = 'posted' AND journal_date <= ${today}::date`;
  return l?.d && l.d < year.from ? yearOf(tx, e, l.d) : { from: year.from, to: today };
}

// ---- Figures --------------------------------------------------------------
const value = (r: AccountRow) => normalBalance(r.account_type, BigInt(r.debit_minor), BigInt(r.credit_minor));
const sum = (xs: { now: bigint; before: bigint }[]) => xs.reduce((a, x) => ({ now: a.now + x.now, before: a.before + x.before }), { now: 0n, before: 0n });

function groups(type: AccountType, now: AccountRow[], before: AccountRow[], label: (subtype: string) => string): Group[] {
  const prior = new Map(before.map((r) => [r.id, value(r)]));
  const out = new Map<string, Line[]>();
  for (const r of now) {
    if (r.account_type !== type) continue;
    const line = { id: r.id, code: r.code, name: r.name, now: value(r), before: prior.get(r.id) ?? 0n };
    if (line.now === 0n && line.before === 0n) continue;
    const key = label(r.subtype);
    out.set(key, [...(out.get(key) ?? []), line]);
  }
  return [...out].map(([l, lines]) => ({ label: l, lines, ...sum(lines) }));
}
const surplus = (rows: AccountRow[]) => rows.reduce((a, r) => a + (r.account_type === "income" ? value(r) : r.account_type === "expense" ? -value(r) : 0n), 0n);

/** What the figures leave out or may still change. */
async function standing(tx: Tx, entityId: string, r: { from?: string; to: string }) {
  const [s] = await tx<{ unposted: number; open: boolean }[]>`
    SELECT (SELECT count(*)::int FROM journals WHERE financial_entity_id = ${entityId} AND status IN ('draft','submitted')
              AND journal_date <= ${r.to}::date AND (${r.from ?? null}::date IS NULL OR journal_date >= ${r.from ?? null}::date)) AS unposted,
           EXISTS (SELECT 1 FROM accounting_periods WHERE financial_entity_id = ${entityId} AND status = 'open'
              AND start_date <= ${r.to}::date AND (${r.from ?? null}::date IS NULL OR end_date >= ${r.from ?? null}::date)) AS open`;
  return s;
}

export type FundLine = { id: string | null; name: string; restriction: string | null; income: bigint; expense: bigint };

export async function incomeStatement(tx: Tx, entityId: string, range: Range, prior: Range | null) {
  const now = await accountsWithTotals(tx, entityId, range.to, range.from);
  const before = prior ? await accountsWithTotals(tx, entityId, prior.to, prior.from) : [];
  const income = groups("income", now, before, (s) => subtypeLabel("income", s));
  const expense = groups("expense", now, before, (s) => subtypeLabel("expense", s));
  const funds = (await tx<{ id: string | null; name: string | null; restriction: string | null; income: string; expense: string }[]>`
    SELECT f.id, f.name, f.restriction,
           coalesce(sum(l.credit_minor - l.debit_minor) FILTER (WHERE a.account_type = 'income'), 0)::text AS income,
           coalesce(sum(l.debit_minor - l.credit_minor) FILTER (WHERE a.account_type = 'expense'), 0)::text AS expense
      FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN ledger_accounts a ON a.id = l.account_id LEFT JOIN funds f ON f.id = l.fund_id
     WHERE j.financial_entity_id = ${entityId} AND j.status = 'posted' AND a.account_type IN ('income','expense')
       AND j.journal_date BETWEEN ${range.from}::date AND ${range.to}::date
     GROUP BY f.id, f.name, f.restriction ORDER BY f.name NULLS LAST`)
    .map((f): FundLine => ({ id: f.id, name: f.name ?? "No fund recorded", restriction: f.restriction, income: BigInt(f.income), expense: BigInt(f.expense) }));
  return {
    range, prior, income, expense, funds, totalIncome: sum(income), totalExpense: sum(expense),
    surplus: { now: surplus(now), before: surplus(before) },
    hasPrior: before.some((r) => r.entries > 0), ...await standing(tx, entityId, range),
  };
}
export type IncomeStatement = Awaited<ReturnType<typeof incomeStatement>>;

const LONG_TERM = new Set(["fixed_asset", "other_asset", "long_term_liability"]);

/** `prior`: the date to compare with, normally the end of the year before. */
export async function balanceSheet(tx: Tx, e: Entity, asOf: string, prior: string | null) {
  const at = async (d: string) => {
    const all = await accountsWithTotals(tx, e.id, d), year = await yearOf(tx, e, d);
    const thisYear = surplus(await accountsWithTotals(tx, e.id, d, year.from));
    return { all, thisYear, earlier: surplus(all) - thisYear };
  };
  const now = await at(asOf), before = prior ? await at(prior) : { all: [], thisYear: 0n, earlier: 0n };
  const assets = groups("asset", now.all, before.all, (s) => (LONG_TERM.has(s) ? "Fixed and long-term assets" : "Current assets"));
  const liabilities = groups("liability", now.all, before.all, (s) => (LONG_TERM.has(s) ? "Long-term liabilities" : "Current liabilities"));
  const funds = groups("net_assets", now.all, before.all, () => "Funds");
  const results: Line[] = [
    { id: null, code: "", name: "Surplus or deficit from earlier years", now: now.earlier, before: before.earlier },
    { id: null, code: "", name: "Surplus or deficit this year", now: now.thisYear, before: before.thisYear },
  ].filter((l) => l.now !== 0n || l.before !== 0n);
  if (results.length) funds.push({ label: "Income less expenses, not yet moved to a fund", lines: results, ...sum(results) });
  const totalAssets = sum(assets), totalLiabilities = sum(liabilities), totalFunds = sum(funds);
  return {
    asOf, prior, assets, liabilities, funds, totalAssets, totalLiabilities, totalFunds,
    balanced: totalAssets.now === totalLiabilities.now + totalFunds.now,
    hasPrior: before.all.some((r) => r.entries > 0), ...await standing(tx, e.id, { to: asOf }),
  };
}
export type BalanceSheet = Awaited<ReturnType<typeof balanceSheet>>;

// ---- What was asked for in the address ------------------------------------
export type StatementQuery = { from?: string; to?: string; asOf?: string; compare?: string };
export async function readIncomeQuery(tx: Tx, e: Entity, q: StatementQuery, today: string) {
  const range = q.from && q.to && isDate(q.from) && isDate(q.to) && q.from <= q.to ? { from: q.from, to: q.to } : await defaultRange(tx, e, today);
  const compare: Compare = q.compare === "previous" || q.compare === "none" ? q.compare : "last_year";
  return { range, compare, prior: compareRange(range, compare) };
}
export async function readBalanceQuery(tx: Tx, e: Entity, q: StatementQuery, today: string) {
  const asOf = q.asOf && isDate(q.asOf) ? q.asOf : today;
  return { asOf, prior: q.compare === "none" ? null : addDays((await yearOf(tx, e, asOf)).from, -1) };
}

// ---- CSV ------------------------------------------------------------------
export type Section = { title: string; groups: Group[]; total?: { label: string; now: bigint; before: bigint } };
export const incomeSections = (s: IncomeStatement): Section[] => [
  { title: "Income", groups: s.income, total: { label: "Total income", ...s.totalIncome } },
  { title: "Expenses", groups: s.expense, total: { label: "Total expenses", ...s.totalExpense } },
];
export const balanceSections = (s: BalanceSheet): Section[] => [
  { title: "Assets", groups: s.assets, total: { label: "Total assets", ...s.totalAssets } },
  { title: "Liabilities", groups: s.liabilities, total: { label: "Total liabilities", ...s.totalLiabilities } },
  { title: "Funds", groups: s.funds, total: { label: "Total funds", ...s.totalFunds } },
];
