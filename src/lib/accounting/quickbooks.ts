/**
 * QuickBooks import (Online and Desktop). Parishes move their books by
 * exporting two standard reports to CSV:
 *   1. Account List   (QBO: Reports > Account List; Desktop: Lists > Chart of Accounts > Reports > Account Listing)
 *   2. Trial Balance  (as at the day before go-live) for opening balances
 * An Account List with a balance column also works for balance-sheet openings.
 * Parsing is tolerant: title rows are skipped, headers are found by name, and
 * "Parent:Child" sub-accounts keep their hierarchy.
 */
import type { AccountType } from "./catalog";

/** RFC 4180 CSV (quotes, doubled quotes, CR/LF, BOM). Some banks separate with semicolons or tabs. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const s = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delimiter) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some((x) => x !== ""));
}

/** "1,234.50", "(1,234.50)", "-1234", "KES 1,000" -> signed minor units; blank -> null. */
export function parseAmount(raw: string | undefined): bigint | null {
  if (raw == null) return null;
  let s = raw.replace(/(KES|KSH|Ksh|Kshs\.?|\s)/g, "").replace(/,/g, "");
  if (s === "" || s === "-") return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`"${raw}" is not an amount`);
  const v = BigInt(m[1]) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
  return neg ? -v : v;
}

/** QuickBooks account type (Online or Desktop wording) -> Church OS type and subtype. */
export function mapQuickBooksType(qbType: string, detail = "", name = ""): { type: AccountType; subtype: string } | null {
  const t = qbType.toLowerCase().replace(/\s+/g, " ").trim();
  const d = `${detail} ${name}`.toLowerCase();
  if (t === "bank") return { type: "asset", subtype: /cash on hand|petty cash|cash in hand/.test(d) ? "cash" : /m-?pesa|mobile/.test(d) ? "mobile_money" : "bank" };
  if (t.startsWith("accounts receivable")) return { type: "asset", subtype: "receivable" };
  if (t.startsWith("other current asset")) return { type: "asset", subtype: /undeposited|cash/.test(d) ? "cash" : "other_current_asset" };
  if (t.startsWith("fixed asset")) return { type: "asset", subtype: "fixed_asset" };
  if (t.startsWith("other asset")) return { type: "asset", subtype: "other_asset" };
  if (t.startsWith("accounts payable")) return { type: "liability", subtype: "payable" };
  if (t === "credit card") return { type: "liability", subtype: "credit_card" };
  if (t.startsWith("other current liabilit")) return { type: "liability", subtype: "other_current_liability" };
  if (t.startsWith("long term liabilit")) return { type: "liability", subtype: "long_term_liability" };
  if (t === "equity") {
    if (/opening balance/.test(d)) return { type: "net_assets", subtype: "opening_balance" };
    if (/retained/.test(d)) return { type: "net_assets", subtype: "retained_surplus" };
    if (/restricted/.test(d)) return { type: "net_assets", subtype: "restricted_fund" };
    return { type: "net_assets", subtype: "accumulated_fund" };
  }
  if (t === "income") {
    if (/tithe/.test(d)) return { type: "income", subtype: "tithe" };
    if (/offertor|collection|sadaka/.test(d)) return { type: "income", subtype: "offertory" };
    if (/donat|gift|contribution/.test(d)) return { type: "income", subtype: "donation" };
    if (/grant/.test(d)) return { type: "income", subtype: "grant" };
    if (/rent/.test(d)) return { type: "income", subtype: "rental" };
    if (/fee/.test(d)) return { type: "income", subtype: "fees" };
    return { type: "income", subtype: "other_income" };
  }
  if (t === "other income") return { type: "income", subtype: "other_income" };
  if (t.startsWith("cost of goods sold")) return { type: "expense", subtype: "cost_of_sales" };
  if (t === "expense" || t === "expenses" || t === "other expense") {
    if (/salar|wage|stipend|allowance|payroll|clergy/.test(d)) return { type: "expense", subtype: "personnel" };
    if (/electric|water|utilit|kplc/.test(d)) return { type: "expense", subtype: "utilities" };
    if (/repair|maint/.test(d)) return { type: "expense", subtype: "maintenance" };
    if (/depreciat/.test(d)) return { type: "expense", subtype: "depreciation" };
    if (/liturg|pastoral|catech/.test(d)) return { type: "expense", subtype: "pastoral" };
    if (/assessment|remittance|diocesan/.test(d)) return { type: "expense", subtype: "transfer" };
    if (/office|admin|bank charge|stationer/.test(d)) return { type: "expense", subtype: "administration" };
    return { type: "expense", subtype: "other_expense" };
  }
  return null;
}

export type QbAccount = {
  fullName: string;       // "Bank Accounts:Equity Bank"
  name: string;           // "Equity Bank"
  parentFullName: string | null;
  number: string | null;
  qbType: string;
  detailType: string;
  description: string;
  /** Signed: positive = debit balance. Null when the file has no balances. */
  balance: bigint | null;
};
export type QbImport = { kind: "account_list" | "trial_balance"; accounts: QbAccount[]; warnings: string[] };

const norm = (h: string) => h.toLowerCase().replace(/[^a-z#]/g, "");
const isTotal = (s: string) => /^total\b/i.test(s) || /^TOTAL$/.test(s);

/**
 * Read an Account List or Trial Balance CSV. For an Account List, balances
 * are on the account's normal side (QuickBooks shows liabilities and equity
 * as positive), so they are converted to debit-positive here once the type
 * is known. A Trial Balance has explicit Debit / Credit columns.
 */
export function readQuickBooks(text: string): QbImport {
  const rows = parseCsv(text);
  const warnings: string[] = [];
  // Find the header row.
  let h = -1;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cols = rows[i].map(norm);
    if ((cols.includes("type") || cols.includes("accounttype")) && cols.some((c) => ["account", "fullname", "name", "accountname"].includes(c))) { h = i; break; }
    if (cols.includes("debit") && cols.includes("credit")) { h = i; break; }
  }
  if (h < 0) throw new Error("This does not look like a QuickBooks Account List or Trial Balance export (no header row with Account and Type, or Debit and Credit).");
  const head = rows[h].map(norm);
  const col = (...names: string[]) => head.findIndex((c) => names.includes(c));

  if (head.includes("debit") && head.includes("credit") && col("type", "accounttype") < 0) {
    // Trial balance: first column = account, Debit, Credit.
    const iName = Math.max(0, col("account", "fullname", "name", "accountname"));
    const iDr = col("debit"), iCr = col("credit");
    const accounts: QbAccount[] = [];
    for (const r of rows.slice(h + 1)) {
      const full = r[iName] ?? "";
      if (!full || isTotal(full)) continue;
      const dr = parseAmount(r[iDr]) ?? 0n, cr = parseAmount(r[iCr]) ?? 0n;
      const { number, rest } = splitNumber(full);
      accounts.push({ ...names(rest), number, qbType: "", detailType: "", description: "", balance: dr - cr });
    }
    return { kind: "trial_balance", accounts, warnings };
  }

  const iName = col("fullname", "account", "name", "accountname");
  const iType = col("type", "accounttype");
  const iDetail = col("detailtype");
  const iDesc = col("description");
  const iNum = col("account#", "accnt#", "number", "accountnumber", "accountno", "accnt");
  const iBal = col("totalbalance", "balance", "balancetotal", "qbobalance", "bankbalance");
  const accounts: QbAccount[] = [];
  for (const r of rows.slice(h + 1)) {
    const raw = r[iName] ?? "";
    if (!raw || isTotal(raw)) continue;
    const qbType = r[iType] ?? "";
    let number = iNum >= 0 && r[iNum] ? r[iNum] : null;
    let full = raw;
    if (!number) { const s = splitNumber(raw); number = s.number; full = s.rest; }
    const bal = iBal >= 0 ? parseAmount(r[iBal]) : null;
    const mapped = mapQuickBooksType(qbType, r[iDetail] ?? "", full);
    if (!mapped) warnings.push(`"${raw}": QuickBooks type "${qbType || "blank"}" is not recognised; it was imported as Other asset. Check it.`);
    const normal = mapped && ["liability", "net_assets", "income"].includes(mapped.type) ? -1n : 1n;
    accounts.push({
      ...names(full), number, qbType, detailType: iDetail >= 0 ? r[iDetail] ?? "" : "", description: iDesc >= 0 ? r[iDesc] ?? "" : "",
      balance: bal == null ? null : bal * normal,
    });
  }
  return { kind: "account_list", accounts, warnings };
}

function names(full: string) {
  const parts = full.split(":").map((p) => p.trim()).filter(Boolean);
  return { fullName: parts.join(":"), name: parts[parts.length - 1] ?? full, parentFullName: parts.length > 1 ? parts.slice(0, -1).join(":") : null };
}
/** QuickBooks Online may prefix numbers: "1010 Cash on hand". */
function splitNumber(s: string) {
  const m = /^(\d{3,10})\s+(.+)$/.exec(s);
  return m ? { number: m[1], rest: m[2] } : { number: null, rest: s };
}
