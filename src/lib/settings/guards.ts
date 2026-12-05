/**
 * Pure rules for access administration, kept free of I/O so they can be
 * unit-tested and reused by every settings action.
 */
import { PERMISSIONS } from "@/lib/rbac/catalogue";

const SENSITIVE = new Set(PERMISSIONS.filter((p) => p.sensitive).map((p) => p.code));
const PRIVILEGED_ACTIONS = new Set(["approve", "post", "pay", "reverse", "verify", "configure", "administer"]);
const MONEY_MODULES = new Set(["finance", "expenditure", "accounting", "hr_payroll", "welfare"]);
const MONEY_ACTIONS = new Set(["approve", "post", "pay", "reverse"]);

/** Holding this permission means the role must use MFA (blueprint §9). */
export function isPrivileged(code: string) {
  const [module, , action] = code.split(".");
  return SENSITIVE.has(code) || PRIVILEGED_ACTIONS.has(action) || module === "hr_payroll";
}

export function needsMfa(codes: Iterable<string>) {
  for (const c of codes) if (isPrivileged(c)) return true;
  return false;
}

/**
 * Segregation of duties for a single role. Returns a reason when the set of
 * permissions is not allowed together, otherwise null.
 *  - Whoever administers access must not also approve, post, pay or reverse money.
 */
export function sodProblem(codes: Iterable<string>): string | null {
  const set = new Set(codes);
  if (!set.has("settings.access.administer")) return null;
  for (const c of set) {
    const [module, , action] = c.split(".");
    if (MONEY_MODULES.has(module) && MONEY_ACTIONS.has(action)) {
      return `A role that administers access cannot also hold "${c}" (segregation of duties).`;
    }
  }
  return null;
}

/** Same resource can be created and approved by one role: allowed, but flagged (record-level maker-checker applies). */
export function makerCheckerPairs(codes: Iterable<string>) {
  const set = new Set(codes);
  const out: string[] = [];
  for (const c of set) {
    const [m, r, a] = c.split(".");
    if (a === "create" && (set.has(`${m}.${r}.approve`) || set.has(`${m}.${r}.verify`))) out.push(`${m}.${r}`);
  }
  return out;
}

/** "1,250.50" -> 125050n (minor units). Rejects floats beyond 2 dp and negatives. */
export function parseMoneyToMinor(input: string): bigint | null {
  const s = input.replace(/[,\s]/g, "");
  if (s === "") return null;
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error("An amount must be a positive number with at most 2 decimals.");
  return BigInt(m[1]) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
}

/** "1.5" -> 150 basis points. 0-100% with at most 2 decimals. */
export function parsePercentToBp(input: string): number {
  const s = input.trim().replace(/%$/, "");
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error("A rate must be a percentage with at most 2 decimals, e.g. 1.5");
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bp > 10000) throw new Error("A rate cannot be more than 100%.");
  return bp;
}

export const bpToPercent = (bp: number) => `${Math.trunc(bp / 100)}${bp % 100 ? "." + String(bp % 100).padStart(2, "0").replace(/0$/, "") : ""}%`;

export function minorToMoney(minor: string | bigint | null | undefined, currency = "KES") {
  if (minor == null || minor === "") return "No limit";
  const v = BigInt(minor);
  const whole = (v / 100n).toLocaleString("en-KE");
  const cents = v % 100n;
  return `${currency} ${whole}${cents ? "." + String(cents).padStart(2, "0") : ""}`;
}
