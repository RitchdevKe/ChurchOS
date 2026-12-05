/**
 * Turn a verified collection batch into journal lines using the books'
 * posting mappings. Pure, so it can be tested and previewed.
 *   Debit:  the deposit account of each payment method (cash, M-Pesa...)
 *   Credit: the income (or liability) account of each category, in the
 *           category's fund when it has one (restricted purpose kept).
 */
export type BatchLine = { categoryCode: string; categoryName: string; categoryFundCode: string | null; method: string; amount: bigint };
export type Mapping = { key: string; accountId: string; fundId: string | null };
export type JLine = { accountId: string; debit: bigint; credit: bigint; fundId: string | null; orgUnitId: string | null; description: string };

export function collectionJournal(lines: BatchLine[], mappings: Mapping[], funds: { id: string; code: string }[], orgUnitId: string):
  { missing: string[] } | { lines: JLine[]; total: bigint } {
  const map = new Map(mappings.map((m) => [m.key, m]));
  const missing = new Set<string>();
  const debit = new Map<string, bigint>(), credit = new Map<string, { amount: bigint; fundId: string | null; accountId: string; name: string }>();
  for (const l of lines) {
    const dm = map.get(`method:${l.method}`);
    const cm = map.get(`category:${l.categoryCode}`);
    if (!dm) missing.add(`method:${l.method}`);
    if (!cm) missing.add(`category:${l.categoryCode}`);
    if (!dm || !cm) continue;
    debit.set(dm.accountId, (debit.get(dm.accountId) ?? 0n) + l.amount);
    // A category tied to a fund always posts to that fund, whatever the mapping says.
    const fundId = l.categoryFundCode ? funds.find((f) => f.code === l.categoryFundCode)?.id ?? null : cm.fundId;
    if (l.categoryFundCode && !fundId) missing.add(`fund:${l.categoryFundCode}`);
    const k = `${cm.accountId}|${fundId ?? ""}`;
    const prev = credit.get(k);
    credit.set(k, { amount: (prev?.amount ?? 0n) + l.amount, fundId, accountId: cm.accountId, name: prev ? `${prev.name}, ${l.categoryName}` : l.categoryName });
  }
  if (missing.size) return { missing: [...missing] };
  const out: JLine[] = [
    ...[...debit].map(([accountId, amount]) => ({ accountId, debit: amount, credit: 0n, fundId: null, orgUnitId, description: "Collection received" })),
    ...[...credit.values()].map((c) => ({ accountId: c.accountId, debit: 0n, credit: c.amount, fundId: c.fundId, orgUnitId, description: c.name })),
  ];
  return { lines: out, total: lines.reduce((a, l) => a + l.amount, 0n) };
}

export const describeKey = (k: string) => {
  const [kind, v] = k.split(":");
  return kind === "method" ? `payment method "${v}"` : kind === "fund" ? `fund ${v} (not in these books)` : `category ${v}`;
};
