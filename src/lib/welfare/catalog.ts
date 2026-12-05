/**
 * Welfare labels and small pure helpers (education and health of priests and seminarians).
 * Kept free of I/O so pages, actions and tests share them.
 */
type Tone = "ocean" | "mint" | "grey" | "amber";

export const STUDENT_TYPES: Record<string, string> = { priest: "Priest", seminarian: "Seminarian" };

export const LEVELS: Record<string, string> = {
  propaedeutic: "Propaedeutic year", philosophy: "Philosophy (seminary)", theology: "Theology (seminary)",
  certificate: "Certificate", diploma: "Diploma", bachelor: "Bachelor's", licentiate: "Licentiate", masters: "Master's",
  doctorate: "Doctorate", other: "Other",
};

export const STUDY_STATUS: Record<string, { label: string; tone: Tone }> = {
  planned: { label: "Planned", tone: "grey" }, active: { label: "Studying", tone: "mint" }, suspended: { label: "Suspended", tone: "amber" },
  completed: { label: "Completed", tone: "ocean" }, withdrawn: { label: "Withdrawn", tone: "grey" },
};

export const FUNDING: Record<string, string> = {
  diocese: "Diocese", external: "External scholarship", mixed: "Diocese and a sponsor",
};

export const REPORT_KINDS: Record<string, string> = {
  academic_results: "Academic results", sponsor_report: "Report to the sponsor", report_to_bishop: "Report to the Bishop",
  fee_statement: "Fee statement", other: "Other",
};

export const SCHEME_KINDS: Record<string, string> = {
  public_scheme: "Public scheme (e.g. SHA)", private_insurer: "Private insurer", diocesan_fund: "Diocesan medical fund",
  overseas_cover: "Overseas cover (students abroad)",
};

export const EDUCATION_CATEGORIES: Record<string, string> = {
  tuition: "School fees / tuition", accommodation: "Accommodation", upkeep: "Upkeep / stipend", travel: "Travel",
  books_research: "Books & research", visa_permits: "Visa & permits", other_education: "Other",
};
export const HEALTH_CATEGORIES: Record<string, string> = {
  hospital: "Hospital (inpatient)", outpatient: "Outpatient", medication: "Medication", dental_optical: "Dental & optical",
  premium: "Premium / contribution", other_health: "Other",
};
export const CATEGORY_LABEL: Record<string, string> = { ...EDUCATION_CATEGORIES, ...HEALTH_CATEGORIES };

export const PAID_BY: Record<string, string> = {
  diocese: "The Diocese", sponsor: "The sponsor (scholarship)", scheme: "The medical scheme / insurer", self: "The person",
};

export const EXPENSE_STATUS: Record<string, { label: string; tone: Tone }> = {
  requested: { label: "Awaiting approval", tone: "amber" }, approved: { label: "Approved, to pay", tone: "ocean" },
  rejected: { label: "Rejected", tone: "grey" }, cancelled: { label: "Cancelled", tone: "grey" },
  paid: { label: "Paid", tone: "mint" }, recorded: { label: "Paid by others", tone: "grey" },
};

export const PAYMENT_METHODS: Record<string, string> = {
  bank_transfer: "Bank transfer", international_wire: "International wire", mpesa: "M-Pesa", cheque: "Cheque", cash: "Cash",
};

/** Currencies common for studies abroad; any ISO code is accepted by the database. */
export const CURRENCIES = ["KES", "EUR", "USD", "GBP", "CHF", "UGX", "TZS", "ZAR", "CAD", "AUD"] as const;

/** Countries where Kenyan priests and seminarians commonly study. */
export const COUNTRIES = ["KE", "IT", "DE", "AT", "ES", "FR", "BE", "IE", "GB", "PL", "US", "CA", "PH", "IN", "NG", "UG", "TZ", "ZA", "AU"] as const;

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
export const countryName = (code: string) => {
  try { return regionNames.of(code) ?? code; } catch { return code; }
};
export const abroad = (country: string) => country !== "KE";

/** Money in a given currency from minor units, e.g. "EUR 4,500.00". */
export function money(minor: string | bigint | number | null | undefined, currency = "KES") {
  if (minor == null || minor === "") return "-";
  const v = BigInt(minor);
  const neg = v < 0n, a = neg ? -v : v;
  const s = `${(a / 100n).toLocaleString("en-KE")}.${String(a % 100n).padStart(2, "0")}`;
  return `${neg ? "-" : ""}${currency} ${s}`;
}

/** Base-currency minor units for an amount and rate, rounded as the database does. */
export function toKesMinor(amountMinor: bigint, fxRate: string): bigint {
  const [w, f = ""] = fxRate.split(".");
  const scaled = BigInt(w + f.padEnd(6, "0").slice(0, 6)); // rate x 1e6
  const prod = amountMinor * scaled;
  return (prod + 500_000n) / 1_000_000n;
}

/** A rate like "148.25" or "1": positive, at most 6 decimals. */
export function parseRate(input: string): string | null {
  const s = input.replace(/[,\s]/g, "");
  if (!/^\d{1,8}(\.\d{1,6})?$/.test(s) || Number(s) <= 0) return null;
  return s;
}

/**
 * The approval limit that applies to a principal for a permission on a unit:
 * null means no limit; undefined means the permission is not held there.
 * Any covering grant without a limit lifts the limit; otherwise the highest limit wins.
 */
export function approvalLimit(grants: { permission: string; scopeType: string; coveredOrgUnits: Set<string>; scopeFinancialEntityId: string | null;
  approvalLimitMinor: string | null }[], permission: string, target: { orgUnitId: string; financialEntityId?: string | null }): bigint | null | undefined {
  let best: bigint | null | undefined;
  for (const g of grants) {
    if (g.permission !== permission) continue;
    const covers = g.scopeType === "tenant" || (g.scopeType === "org_unit" && g.coveredOrgUnits.has(target.orgUnitId))
      || (g.scopeType === "financial_entity" && !!target.financialEntityId && g.scopeFinancialEntityId === target.financialEntityId);
    if (!covers) continue;
    if (g.approvalLimitMinor == null) return null;
    const v = BigInt(g.approvalLimitMinor);
    if (best === undefined || (best !== null && v > best)) best = v;
  }
  return best;
}

/** Report state for a due date: overdue, due within 30 days, or later. */
export function reportState(today: string, dueOn: string, submittedOn: string | null): { label: string; tone: Tone } {
  if (submittedOn) return { label: "Received", tone: "mint" };
  if (dueOn < today) return { label: "Overdue", tone: "amber" };
  const days = (Date.parse(dueOn) - Date.parse(today)) / 86400_000;
  return days <= 30 ? { label: "Due soon", tone: "ocean" } : { label: "Due later", tone: "grey" };
}
