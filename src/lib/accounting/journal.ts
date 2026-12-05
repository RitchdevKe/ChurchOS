/**
 * Pure journal rules, shared by the forms (live totals) and the server
 * actions. The database enforces the same rules again when posting.
 */
import { parseMoneyToMinor } from "@/lib/settings/guards";

export type LineInput = { accountId: string; debit: string; credit: string; fundId?: string; orgUnitId?: string; description?: string };
export type Line = { accountId: string; debit: bigint; credit: bigint; fundId: string | null; orgUnitId: string | null; description: string | null };

export const MAX_LINES = 40;

/** Read the repeated line fields of a journal form (lines[0][accountId], ...). */
export function linesFromForm(form: FormData): LineInput[] {
  const rows = new Map<number, Partial<LineInput>>();
  for (const [k, v] of form.entries()) {
    const m = /^lines\[(\d+)\]\[(accountId|debit|credit|fundId|orgUnitId|description)\]$/.exec(k);
    if (!m) continue;
    const i = Number(m[1]);
    if (i >= MAX_LINES) continue;
    rows.set(i, { ...rows.get(i), [m[2]]: String(v) });
  }
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => ({
    accountId: r.accountId ?? "", debit: r.debit ?? "", credit: r.credit ?? "", fundId: r.fundId, orgUnitId: r.orgUnitId, description: r.description,
  }));
}

/** Validate and convert lines; blank rows are ignored. Returns an error message or the lines and totals. */
export function checkLines(input: LineInput[], { requireBalanced = true } = {}):
  { error: string } | { lines: Line[]; debit: bigint; credit: bigint } {
  const lines: Line[] = [];
  for (const [i, r] of input.entries()) {
    const blank = !r.accountId && !r.debit.trim() && !r.credit.trim();
    if (blank) continue;
    const n = i + 1;
    if (!r.accountId) return { error: `Line ${n}: choose an account.` };
    let debit: bigint, credit: bigint;
    try {
      debit = parseMoneyToMinor(r.debit) ?? 0n;
      credit = parseMoneyToMinor(r.credit) ?? 0n;
    } catch {
      return { error: `Line ${n}: amounts must be positive numbers with at most 2 decimals.` };
    }
    if ((debit > 0n) === (credit > 0n)) return { error: `Line ${n}: enter either a debit or a credit, not both or neither.` };
    lines.push({
      accountId: r.accountId, debit, credit, fundId: r.fundId || null, orgUnitId: r.orgUnitId || null,
      description: r.description?.trim() ? r.description.trim().slice(0, 300) : null,
    });
  }
  if (lines.length < 2) return { error: "A journal needs at least two lines." };
  const debit = lines.reduce((a, l) => a + l.debit, 0n);
  const credit = lines.reduce((a, l) => a + l.credit, 0n);
  if (requireBalanced && debit !== credit) {
    return { error: `The journal does not balance: debits ${fmt(debit)}, credits ${fmt(credit)}, difference ${fmt(debit - credit)}.` };
  }
  return { lines, debit, credit };
}

const fmt = (m: bigint) => {
  const neg = m < 0n, a = neg ? -m : m;
  return `${neg ? "-" : ""}${(a / 100n).toLocaleString("en-KE")}.${String(a % 100n).padStart(2, "0")}`;
};

/** A reversal swaps debits and credits, line for line. */
export const reverseLines = <T extends { debit: bigint; credit: bigint }>(lines: T[]): T[] =>
  lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Monthly periods of a financial year that starts in `startMonth` (1-12) and ends in `fiscalYear`. */
export function fiscalYearPeriods(fiscalYear: number, startMonth: number) {
  const firstYear = startMonth === 1 ? fiscalYear : fiscalYear - 1;
  const out: { name: string; start: string; end: string }[] = [];
  for (let i = 0; i < 12; i++) {
    const m0 = (startMonth - 1 + i) % 12;
    const y = firstYear + Math.floor((startMonth - 1 + i) / 12);
    const start = new Date(Date.UTC(y, m0, 1));
    const end = new Date(Date.UTC(y, m0 + 1, 0));
    out.push({
      name: `${MONTHS[m0]} ${y}`,
      start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10),
    });
  }
  return out;
}
