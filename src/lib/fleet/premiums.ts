import type { Tx } from "@/lib/db";

export const PAYMENT_METHODS: Record<string, string> = {
  bank_transfer: "Bank transfer", cheque: "Cheque", mpesa: "M-Pesa", cash: "Cash", premium_finance: "Premium finance (IPF)",
};

/**
 * What is owed on a policy. A policy is tracked once it has a due date or a payment; older ones
 * have neither, so they are shown as not tracked rather than as a debt nobody has checked.
 */
export type PremiumState = "paid" | "owing" | "overdue" | "untracked" | "cancelled";
export const PREMIUM_STATE: Record<PremiumState, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  paid: { label: "Paid in full", tone: "mint" }, owing: { label: "Balance owing", tone: "ocean" }, overdue: { label: "Overdue", tone: "amber" },
  untracked: { label: "Payments not tracked", tone: "grey" }, cancelled: { label: "Cancelled", tone: "grey" },
};

export function premiumPosition(p: { status: string; total: bigint; paid: bigint; due: string | null }, today: string): { state: PremiumState; balance: bigint } {
  const balance = p.total - p.paid;
  if (p.status === "cancelled") return { state: "cancelled", balance: 0n };
  if (!p.due && p.paid === 0n) return { state: "untracked", balance: 0n };
  if (balance <= 0n) return { state: "paid", balance: 0n };
  return { state: p.due && p.due < today ? "overdue" : "owing", balance };
}

export type PremiumRow = {
  id: string; vehicle_id: string; registration_no: string; insurer: string; policy_number: string; start_date: string; end_date: string;
  premium_due_on: string | null; status: string; total: bigint; paid: bigint; balance: bigint; state: PremiumState;
};
export type PaymentRow = {
  id: string; policy_id: string; registration_no: string; insurer: string; policy_number: string; paid_on: string; amount_minor: string;
  method: string; reference: string; notes: string | null; by: string | null; voided_at: Date | null; void_reason: string | null;
};

export async function premiumRows(tx: Tx, vehicleIds: string[], today: string): Promise<PremiumRow[]> {
  const rows = await tx<(Omit<PremiumRow, "total" | "paid" | "balance" | "state"> & { total: string; paid: string })[]>`
    SELECT p.id, p.vehicle_id, v.registration_no, p.insurer, p.policy_number, p.start_date::text, p.end_date::text, p.premium_due_on::text, p.status,
           p.total_premium_minor::text AS total,
           coalesce((SELECT sum(x.amount_minor) FROM insurance_payments x WHERE x.policy_id = p.id AND x.voided_at IS NULL), 0)::text AS paid
      FROM insurance_policies p JOIN vehicles v ON v.id = p.vehicle_id
     WHERE p.vehicle_id = ANY(${vehicleIds}::uuid[]) ORDER BY p.end_date DESC, v.registration_no`;
  return rows.map((r) => {
    const total = BigInt(r.total), paid = BigInt(r.paid);
    return { ...r, total, paid, ...premiumPosition({ status: r.status, total, paid, due: r.premium_due_on }, today) };
  });
}

export async function paymentRows(tx: Tx, vehicleIds: string[], limit = 100) {
  return tx<PaymentRow[]>`
    SELECT x.id, x.policy_id, v.registration_no, p.insurer, p.policy_number, x.paid_on::text, x.amount_minor::text, x.method, x.reference, x.notes,
           u.display_name AS by, x.voided_at, x.void_reason
      FROM insurance_payments x JOIN insurance_policies p ON p.id = x.policy_id JOIN vehicles v ON v.id = p.vehicle_id
      LEFT JOIN users u ON u.id = x.created_by
     WHERE p.vehicle_id = ANY(${vehicleIds}::uuid[]) ORDER BY x.paid_on DESC, x.created_at DESC LIMIT ${limit}`;
}
