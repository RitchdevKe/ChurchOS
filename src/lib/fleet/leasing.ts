/**
 * Associations and vehicle leasing: labels and the charge rule (pure, shared by pages, actions and tests).
 * ASSUMPTION: a part day counts as a day, a month is 30 days and a part month counts as a month.
 * The Diocese must confirm these rules; the rate itself is agreed per lease.
 */
type Tone = "ocean" | "mint" | "grey" | "amber";

export const ASSOCIATION_KINDS: Record<string, string> = {
  cma: "CMA (Catholic Men Association)", cwa: "CWA (Catholic Women Association)", pmc: "PMC (Pontifical Missionary Childhood)",
  yasa: "YASA (young adults)", youth: "Catholic Youth", other: "Other",
};
export const ASSOCIATION_SHORT: Record<string, string> = { cma: "CMA", cwa: "CWA", pmc: "PMC", yasa: "YASA", youth: "Youth", other: "Other" };
export const ASSOCIATION_LEVELS: Record<string, string> = { diocesan: "Diocesan", parish: "Parish" };
export const ASSOCIATION_STATUS: Record<string, { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "mint" }, dormant: { label: "Dormant", tone: "amber" }, dissolved: { label: "Dissolved", tone: "grey" },
};

export const DIRECTIONS: Record<string, string> = {
  to_association: "Leased to an association", by_association: "Hired out by an association",
};
export const LESSEE_KINDS: Record<string, string> = { association: "An association", unit: "A parish or office", external: "An outside party" };

export const RATE_BASES: Record<string, string> = {
  per_day: "Per day", per_km: "Per km", per_month: "Per month", fixed: "Fixed amount", free: "Free of charge",
};
const UNIT_WORD: Record<string, [string, string]> = { per_day: ["day", "days"], per_km: ["km", "km"], per_month: ["month", "months"], fixed: ["lease", "lease"] };

export const LEASE_STATUS: Record<string, { label: string; tone: Tone }> = {
  requested: { label: "Awaiting approval", tone: "amber" }, approved: { label: "Approved, not handed over", tone: "ocean" },
  rejected: { label: "Rejected", tone: "grey" }, cancelled: { label: "Cancelled", tone: "grey" },
  active: { label: "With the lessee", tone: "mint" }, returned: { label: "Returned, money due", tone: "amber" },
  closed: { label: "Closed", tone: "grey" },
};

export const RECEIPT_KINDS: Record<string, string> = { deposit: "Deposit", payment: "Payment", refund: "Refund" };
export const RECEIPT_METHODS: Record<string, string> = { mpesa: "M-Pesa", bank_transfer: "Bank transfer", cheque: "Cheque", cash: "Cash" };

/** What a returned lease charges: the units counted and the amount, with the basis in words. */
export function leaseCharge(basis: string, rateMinor: bigint, handedOverAt: Date, returnedAt: Date, distanceKm: number):
  { units: number; chargeMinor: bigint; text: string } {
  if (basis === "free") return { units: 0, chargeMinor: 0n, text: "Free of charge" };
  const hours = Math.max(0, (returnedAt.getTime() - handedOverAt.getTime()) / 3_600_000);
  const days = Math.max(1, Math.ceil(hours / 24 - 1e-9));
  const units = basis === "per_day" ? days : basis === "per_km" ? Math.max(0, distanceKm)
    : basis === "per_month" ? Math.max(1, Math.ceil(days / 30)) : 1;
  const chargeMinor = rateMinor * BigInt(units);
  const [one, many] = UNIT_WORD[basis] ?? ["unit", "units"];
  return { units, chargeMinor, text: basis === "fixed" ? "Fixed amount" : `${units.toLocaleString("en-KE")} ${units === 1 ? one : many} × rate` };
}

/** Who gives and who takes, in words. */
export function partyLabel(kind: string, names: { unit?: string | null; association?: string | null; external?: string | null }) {
  if (kind === "association") return names.association ?? "Association";
  if (kind === "unit") return names.unit ?? "Unit";
  return names.external ?? "Outside party";
}
