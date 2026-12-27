/** Pure sums for invoices and budgets, shared by the server and the forms' previews. No I/O. */

const DAY = 86_400_000;
const t = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(t(s)) && new Date(t(s)).toISOString().slice(0, 10) === s;
/** Days from one date to another, both counted. */
export const daysInclusive = (from: string, to: string) => Math.round((t(to) - t(from)) / DAY) + 1;
export const daysLate = (due: string, today: string) => Math.round((t(today) - t(due)) / DAY);
export const addDays = (iso: string, n: number) => new Date(t(iso) + n * DAY).toISOString().slice(0, 10);

export type Proration = { full: bigint; periodFrom: string; periodTo: string; from: string; to: string };

/** Part of a period's charge, by days, to the nearest cent. Returns a message when the dates do not make sense. */
export function prorate(p: Proration): { amount: bigint; days: number; of: number } | { error: string } {
  if (![p.periodFrom, p.periodTo, p.from, p.to].every(isDate)) return { error: "Fill in all four dates." };
  if (p.periodTo < p.periodFrom || p.to < p.from) return { error: "An end date is before its start date." };
  if (p.from < p.periodFrom || p.to > p.periodTo) return { error: "The days charged must fall inside the full period." };
  const of = daysInclusive(p.periodFrom, p.periodTo), days = daysInclusive(p.from, p.to);
  const amount = (p.full * BigInt(days) * 2n + BigInt(of)) / (BigInt(of) * 2n);
  return amount > 0n ? { amount, days, of } : { error: "That works out to nothing to charge." };
}

/**
 * A yearly budget over its months. `skip` months at the start are left out; when `reduce` is set, their
 * share is dropped, otherwise the whole amount is spread over the months left. Odd cents go to the first months.
 */
export function spreadYear(full: bigint, months: number, skip: number, reduce: boolean): { total: bigint; amounts: bigint[] } {
  const n = months - skip;
  if (n <= 0) return { total: 0n, amounts: [] };
  const total = reduce ? (full * BigInt(n) * 2n + BigInt(months)) / (BigInt(months) * 2n) : full;
  const base = total / BigInt(n), extra = Number(total % BigInt(n));
  return { total, amounts: Array.from({ length: n }, (_, i) => base + (i < extra ? 1n : 0n)) };
}

/** Ageing by days past the due date. */
export const BUCKETS = [
  { key: "current", label: "Not yet due" }, { key: "d30", label: "1-30 days" }, { key: "d60", label: "31-60 days" },
  { key: "d90", label: "61-90 days" }, { key: "over", label: "Over 90 days" },
] as const;
export type Bucket = (typeof BUCKETS)[number]["key"];
export function bucketOf(due: string, today: string): Bucket {
  const d = daysLate(due, today);
  return d <= 0 ? "current" : d <= 30 ? "d30" : d <= 60 ? "d60" : d <= 90 ? "d90" : "over";
}

export type AgedParty = { party_id: string; party_name: string; total: bigint; buckets: Record<Bucket, bigint>; count: number };
export function ageByParty(rows: { party_id: string; party_name: string; due_date: string; balance: bigint }[], today: string): AgedParty[] {
  const out = new Map<string, AgedParty>();
  for (const r of rows) {
    if (r.balance <= 0n) continue;
    const p = out.get(r.party_id) ?? { party_id: r.party_id, party_name: r.party_name, total: 0n, count: 0,
      buckets: { current: 0n, d30: 0n, d60: 0n, d90: 0n, over: 0n } };
    p.buckets[bucketOf(r.due_date, today)] += r.balance;
    p.total += r.balance; p.count++;
    out.set(r.party_id, p);
  }
  return [...out.values()].sort((a, b) => (a.total === b.total ? a.party_name.localeCompare(b.party_name) : a.total > b.total ? -1 : 1));
}
