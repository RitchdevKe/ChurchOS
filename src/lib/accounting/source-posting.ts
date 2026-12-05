/**
 * Journals that other modules post through the books' posting mappings (pure, so they can be
 * tested and previewed). Collections have their own builder in lib/collections/posting.
 *
 *  Welfare ('welfare'): a paid expense, in KES at the bill's rate.
 *    Debit  the account mapped to its category  ('category:<code>', optional fund)
 *    Credit the account mapped to how it was paid ('method:<code>')
 *
 *  Leasing ('fleet_leasing'): a closed lease, when the money received equals the amount due.
 *    Debit  the account for each way money came in, net of refunds ('method:<code>'); a net
 *           refund through one method credits that account instead
 *    Credit lease income: 'income:unit' for vehicles the Diocese or a parish holds,
 *           'income:association' for vehicles an association holds (its fund keeps the
 *           association's money apart)
 */
import type { JLine, Mapping } from "@/lib/collections/posting";

export type Built = { missing: string[] } | { lines: JLine[]; total: bigint };

export const WELFARE_METHOD_KEYS = ["bank_transfer", "international_wire", "mpesa", "cheque", "cash"] as const;
export const LEASE_METHOD_KEYS = ["mpesa", "bank_transfer", "cheque", "cash"] as const;
export const LEASE_INCOME_KEYS: Record<string, string> = {
  unit: "Vehicles the Diocese or a parish holds",
  association: "Vehicles an association holds",
};

export function welfareJournal(e: { category: string; categoryLabel: string; method: string; amountKes: bigint; person: string; orgUnitId: string },
  mappings: Mapping[]): Built {
  const map = new Map(mappings.map((m) => [m.key, m]));
  const dr = map.get(`category:${e.category}`), cr = map.get(`method:${e.method}`);
  const missing = [...(!dr ? [`category:${e.category}`] : []), ...(!cr ? [`method:${e.method}`] : [])];
  if (!dr || !cr) return { missing };
  if (e.amountKes <= 0n) return { missing: ["amount"] };
  return {
    total: e.amountKes,
    lines: [
      { accountId: dr.accountId, debit: e.amountKes, credit: 0n, fundId: dr.fundId, orgUnitId: e.orgUnitId, description: `${e.categoryLabel}: ${e.person}`.slice(0, 200) },
      { accountId: cr.accountId, debit: 0n, credit: e.amountKes, fundId: null, orgUnitId: e.orgUnitId, description: "Welfare payment" },
    ],
  };
}

export function leaseJournal(l: { lessorKind: string; lessor: string; amountDue: bigint; orgUnitId: string;
  receipts: { kind: string; method: string; amount: bigint }[] }, mappings: Mapping[]): Built {
  const map = new Map(mappings.map((m) => [m.key, m]));
  const missing = new Set<string>();
  const income = map.get(`income:${l.lessorKind}`);
  if (!income) missing.add(`income:${l.lessorKind}`);
  const net = new Map<string, bigint>();
  for (const r of l.receipts) net.set(r.method, (net.get(r.method) ?? 0n) + (r.kind === "refund" ? -r.amount : r.amount));
  for (const [m, v] of net) if (v !== 0n && !map.get(`method:${m}`)) missing.add(`method:${m}`);
  if (missing.size) return { missing: [...missing] };
  const received = [...net.values()].reduce((a, v) => a + v, 0n);
  if (received !== l.amountDue) return { missing: ["balance"] };
  if (l.amountDue === 0n) return { lines: [], total: 0n };
  // Several methods may share one account: combine them, then split into debit or credit.
  const byAccount = new Map<string, bigint>();
  for (const [m, v] of net) {
    if (v === 0n) continue;
    const a = map.get(`method:${m}`)!.accountId;
    byAccount.set(a, (byAccount.get(a) ?? 0n) + v);
  }
  const lines: JLine[] = [...byAccount].filter(([, v]) => v !== 0n).map(([accountId, v]) => ({
    accountId, debit: v > 0n ? v : 0n, credit: v < 0n ? -v : 0n, fundId: null, orgUnitId: l.orgUnitId,
    description: v > 0n ? "Lease money received" : "Lease refund paid",
  }));
  lines.push({ accountId: income!.accountId, debit: 0n, credit: l.amountDue, fundId: income!.fundId, orgUnitId: l.orgUnitId,
    description: `Vehicle hire: ${l.lessor}`.slice(0, 200) });
  return { lines, total: l.amountDue };
}

export const describeSourceKey = (k: string, labels: Record<string, string> = {}) => {
  const [kind, v] = k.split(":");
  if (kind === "method") return `payment method "${labels[v] ?? v}"`;
  if (kind === "category") return `category "${labels[v] ?? v}"`;
  if (kind === "income") return `lease income for ${LEASE_INCOME_KEYS[v]?.toLowerCase() ?? v}`;
  return k;
};
