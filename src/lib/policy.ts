/**
 * Policy rule kinds (Settings > Rules & rates). Values are configuration,
 * never code: every rate, threshold and numbering scheme is a versioned,
 * effective-dated row approved by a second person.
 *
 * ASSUMPTION (decision D-08): threshold bands seeded for the demo diocese
 * are illustrative and must be validated by the Diocese.
 */
export type PolicyKind = "approval_threshold" | "statutory_rate" | "numbering";

export const POLICY_TABS: Record<string, { kind: PolicyKind; title: string; intro: string }> = {
  approvals: {
    kind: "approval_threshold", title: "Approval thresholds",
    intro: "Who must approve each kind of document, by amount. The highest band has no upper limit.",
  },
  statutory: {
    kind: "statutory_rate", title: "Statutory rates",
    intro: "PAYE, NSSF, SHIF, Housing Levy and other deductions as effective-dated rate tables. Each version must cite its legal source.",
  },
  numbering: {
    kind: "numbering", title: "Document numbering",
    intro: "Number formats for batches, receipts, journals and other documents.",
  },
};

export const THRESHOLD_DOCUMENTS = [
  { code: "expense_request", label: "Expense requests" },
  { code: "remittance", label: "Remittance payments" },
  { code: "manual_journal", label: "Manual journals" },
  { code: "payment_voucher", label: "Payment vouchers" },
  { code: "budget", label: "Budgets" },
];

export const STATUTORY_CODES = [
  { code: "paye", label: "PAYE" },
  { code: "nssf", label: "NSSF" },
  { code: "shif", label: "SHIF" },
  { code: "housing_levy", label: "Affordable Housing Levy" },
  { code: "nita", label: "NITA levy" },
];

export const NUMBERED_DOCUMENTS = [
  { code: "collection_batch", label: "Collection batches" },
  { code: "receipt", label: "Receipts" },
  { code: "remittance", label: "Remittances" },
  { code: "journal", label: "Journals" },
  { code: "expense_request", label: "Expense requests" },
  { code: "purchase_order", label: "Purchase orders" },
  { code: "payment_voucher", label: "Payment vouchers" },
];

export type ThresholdBand = { up_to_minor: string | null; approver_role: string; approvals: 1 | 2 };
export type ThresholdParams = { bands: ThresholdBand[] };

export type StatutoryParams =
  | { method: "percent"; employee_bp: number; employer_bp: number; floor_minor: string | null; cap_minor: string | null }
  | { method: "banded"; bands: { from_minor: string; to_minor: string | null; rate_bp: number }[] };

export type NumberingParams = { prefix: string; padding: number; reset: "yearly" | "never"; include_unit_code: boolean };

export function numberingPreview(p: NumberingParams, year = new Date().getFullYear()) {
  const parts = [p.prefix];
  if (p.include_unit_code) parts.push("SJP");
  if (p.reset === "yearly") parts.push(String(year));
  parts.push("1".padStart(p.padding, "0"));
  return parts.join("-");
}

export function codeLabel(kind: PolicyKind, code: string) {
  const list = kind === "approval_threshold" ? THRESHOLD_DOCUMENTS : kind === "statutory_rate" ? STATUTORY_CODES : NUMBERED_DOCUMENTS;
  return list.find((x) => x.code === code)?.label ?? code;
}
