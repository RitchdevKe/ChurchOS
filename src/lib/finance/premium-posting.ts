import type { Tx } from "@/lib/db";
import type { Mapping, JLine } from "@/lib/collections/posting";
import { PAYMENT_METHODS } from "@/lib/fleet/premiums";

export const PREMIUM_KEYS = ["category:premium", ...Object.keys(PAYMENT_METHODS).map((m) => `method:${m}`)];
export const premiumKeyLabel = (k: string) => (k === "category:premium" ? "vehicle insurance cost" : `payments by ${PAYMENT_METHODS[k.split(":")[1]] ?? k}`);

/** A premium paid: debit the insurance cost, credit how it was paid (a loan, when an insurer's finance plan paid it). */
export function premiumJournal(x: { method: string; amount: bigint; text: string; orgUnitId: string | null }, maps: Mapping[]): { missing: string[] } | { lines: JLine[] } {
  const m = new Map(maps.map((v) => [v.key, v])), dr = m.get("category:premium"), cr = m.get(`method:${x.method}`);
  if (!dr || !cr) return { missing: [...(dr ? [] : ["category:premium"]), ...(cr ? [] : [`method:${x.method}`])] };
  return { lines: [
    { accountId: dr.accountId, debit: x.amount, credit: 0n, fundId: dr.fundId, orgUnitId: x.orgUnitId, description: x.text.slice(0, 200) },
    { accountId: cr.accountId, debit: 0n, credit: x.amount, fundId: null, orgUnitId: x.orgUnitId, description: "Insurance premium paid" },
  ] };
}

export type UnpostedPremium = { id: string; paid_on: string; amount_minor: string; method: string; reference: string; registration_no: string; insurer: string; policy_number: string; entity_id: string };
/** Premium payments not yet in the books. The vehicle's own books, or the diocesan curia's when it has none. */
export const unpostedPremiums = (tx: Tx, o: { entityId?: string; id?: string }) => tx<UnpostedPremium[]>`
  SELECT * FROM (
    SELECT x.id, x.paid_on::text, x.amount_minor::text, x.method, x.reference, v.registration_no, p.insurer, p.policy_number,
           coalesce(v.financial_entity_id, (SELECT e.id FROM financial_entities e WHERE e.entity_type = 'diocesan_curia' AND e.status = 'active' ORDER BY e.created_at LIMIT 1)) AS entity_id
      FROM insurance_payments x JOIN insurance_policies p ON p.id = x.policy_id JOIN vehicles v ON v.id = p.vehicle_id
     WHERE x.voided_at IS NULL AND x.journal_id IS NULL) q
   WHERE (${o.entityId ?? null}::uuid IS NULL OR entity_id = ${o.entityId ?? null}::uuid) AND (${o.id ?? null}::uuid IS NULL OR id = ${o.id ?? null}::uuid)
   ORDER BY paid_on, registration_no`;
