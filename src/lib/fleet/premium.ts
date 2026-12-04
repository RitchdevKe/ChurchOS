/**
 * Expected motor insurance premium, computed from an approved premium-rate
 * version (policy_rules kind 'insurance_rate') and the latest valuation.
 *
 * Nothing here is hardcoded: the rate, minimum premium, extension rates,
 * levies and stamp duty all come from the approved version, which must cite
 * its source (insurer quote, IRA notice, Finance Act). The result keeps every
 * line so the user can see inputs, basis, formula and result.
 *
 * Money is integer minor units (cents) as bigint. Percentages are basis
 * points (1% = 100 bp). Rounding is half-up to the nearest cent.
 */

export const COVER_TYPES = ["comprehensive", "tpft", "tpo"] as const;
export type CoverType = (typeof COVER_TYPES)[number];
export const USAGE_CLASSES = ["private", "commercial", "psv"] as const;
export type UsageClass = (typeof USAGE_CLASSES)[number];

export const EXTENSIONS = ["pvt", "excess_protector", "loss_of_use", "windscreen", "radio", "medical", "towing"] as const;
export type ExtensionCode = (typeof EXTENSIONS)[number];

export type ExtensionRate = { rate_bp: number; min_minor: string | null; fixed_minor: string | null };

export type InsuranceRateParams = {
  usage: UsageClass;
  cover: CoverType;
  /** Basic rate on the sum insured (comprehensive, TPFT). */
  rate_bp: number | null;
  /** Fixed annual premium (third party only). */
  fixed_premium_minor: string | null;
  minimum_premium_minor: string | null;
  extensions: Partial<Record<ExtensionCode, ExtensionRate>>;
  training_levy_bp: number;
  pcf_levy_bp: number;
  stamp_duty_minor: string;
};

export type PremiumLine = { code: string; label: string; basis: string; amount: bigint };
export type PremiumQuote = {
  basic: bigint;
  extensions: PremiumLine[];
  extensionsTotal: bigint;
  trainingLevy: bigint;
  pcfLevy: bigint;
  stampDuty: bigint;
  total: bigint;
  lines: PremiumLine[];
  /** Why the quote may be incomplete (e.g. no valuation). */
  warnings: string[];
};

export const EXTENSION_LABELS: Record<ExtensionCode, string> = {
  pvt: "Political violence & terrorism",
  excess_protector: "Excess protector",
  loss_of_use: "Loss of use (courtesy car)",
  windscreen: "Windscreen (above free limit)",
  radio: "Entertainment unit",
  medical: "Medical expenses",
  towing: "Towing & recovery",
};

/** amount × bp / 10 000, rounded half-up. */
export function applyBp(amount: bigint, bp: number): bigint {
  if (!Number.isInteger(bp) || bp < 0) throw new Error("A rate must be a whole, non-negative number of basis points.");
  return (amount * BigInt(bp) + 5000n) / 10000n;
}

const big = (v: string | null | undefined) => (v == null || v === "" ? null : BigInt(v));
const bpText = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2)}%`;

export function expectedPremium(
  p: InsuranceRateParams,
  sumInsured: bigint | null,
  extensions: readonly string[],
  money: (m: bigint) => string = (m) => `KES ${(Number(m) / 100).toLocaleString("en-KE")}`,
): PremiumQuote {
  const warnings: string[] = [];
  let basic = 0n;
  const lines: PremiumLine[] = [];

  if (p.cover === "tpo") {
    basic = big(p.fixed_premium_minor) ?? 0n;
    lines.push({ code: "basic", label: "Basic premium (third party only)", basis: "Fixed annual premium", amount: basic });
  } else {
    if (sumInsured == null) {
      warnings.push("No valuation on record: the basic premium cannot be computed. Record a valuation first.");
    } else if (p.rate_bp == null) {
      warnings.push("The rate version has no basic rate for this cover.");
    } else {
      const byRate = applyBp(sumInsured, p.rate_bp);
      const min = big(p.minimum_premium_minor);
      basic = min != null && byRate < min ? min : byRate;
      lines.push({
        code: "basic", label: "Basic premium",
        basis: `${bpText(p.rate_bp)} × ${money(sumInsured)}${min != null && byRate < min ? `, raised to the minimum premium ${money(min)}` : ""}`,
        amount: basic,
      });
    }
  }

  const extLines: PremiumLine[] = [];
  for (const code of extensions) {
    const r = p.extensions[code as ExtensionCode];
    const label = EXTENSION_LABELS[code as ExtensionCode] ?? code;
    if (!r) { warnings.push(`${label} has no rate in this version, so it is left out.`); continue; }
    let amount: bigint;
    let basis: string;
    const fixed = big(r.fixed_minor);
    if (fixed != null) { amount = fixed; basis = "Fixed amount"; }
    else if (sumInsured == null) { warnings.push(`${label} needs a valuation, so it is left out.`); continue; }
    else {
      const byRate = applyBp(sumInsured, r.rate_bp);
      const min = big(r.min_minor);
      amount = min != null && byRate < min ? min : byRate;
      basis = `${bpText(r.rate_bp)} × ${money(sumInsured)}${min != null && byRate < min ? `, raised to the minimum ${money(min)}` : ""}`;
    }
    extLines.push({ code, label, basis, amount });
  }
  const extensionsTotal = extLines.reduce((a, l) => a + l.amount, 0n);
  const premium = basic + extensionsTotal;
  const trainingLevy = applyBp(premium, p.training_levy_bp);
  const pcfLevy = applyBp(premium, p.pcf_levy_bp);
  const stampDuty = big(p.stamp_duty_minor) ?? 0n;

  lines.push(...extLines,
    { code: "training_levy", label: "Training levy", basis: `${bpText(p.training_levy_bp)} × ${money(premium)} premium`, amount: trainingLevy },
    { code: "pcf_levy", label: "Policyholders Compensation Fund levy", basis: `${bpText(p.pcf_levy_bp)} × ${money(premium)} premium`, amount: pcfLevy },
    { code: "stamp_duty", label: "Stamp duty", basis: "Fixed per policy", amount: stampDuty });

  return {
    basic, extensions: extLines, extensionsTotal, trainingLevy, pcfLevy, stampDuty,
    total: premium + trainingLevy + pcfLevy + stampDuty, lines, warnings,
  };
}

/**
 * Compare the sum insured with the latest valuation. Under-insurance means a
 * partial loss may be paid only in proportion (the "average" condition);
 * over-insurance means paying premium on value the insurer will not pay out.
 */
export function insuranceAdequacy(sumInsured: bigint | null, valuation: bigint | null): {
  state: "unknown" | "under" | "over" | "ok"; ratioPct: number | null;
} {
  if (sumInsured == null || valuation == null || valuation === 0n) return { state: "unknown", ratioPct: null };
  const ratioPct = Number((sumInsured * 1000n) / valuation) / 10;
  return { state: ratioPct < 90 ? "under" : ratioPct > 110 ? "over" : "ok", ratioPct };
}

export function rateCode(usage: UsageClass, cover: CoverType) {
  return `${usage}_${cover}`;
}

/** Validate params read back from the database (defence in depth). */
export function isRateParams(v: unknown): v is InsuranceRateParams {
  const p = v as InsuranceRateParams;
  return !!p && typeof p === "object" && COVER_TYPES.includes(p.cover) && USAGE_CLASSES.includes(p.usage)
    && Number.isInteger(p.training_levy_bp) && Number.isInteger(p.pcf_levy_bp) && typeof p.stamp_duty_minor === "string";
}
