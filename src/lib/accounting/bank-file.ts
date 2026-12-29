/**
 * Reads a bank statement saved as CSV. Banks name and order their columns differently, so the header row
 * is found by its words, dates are read day first, and the running balance (when the file has one) proves
 * that no line is missing. Pure, so it can be tested.
 */
import { parseAmount, parseCsv } from "./quickbooks";

export type BankLine = { date: string; description: string; reference: string | null; amount: bigint };
export type BankFile = {
  lines: BankLine[];
  /** From the running balance; null when the file has none, or its balances do not follow on. */
  opening: bigint | null; closing: bigint | null;
  /** Why the balances could not be used. */
  balanceNote: string | null;
  /** The account number's last four digits, when the file names the account. */
  last4: string | null;
};

const COLUMNS = {
  date: /^(transaction|trans|txn|tran|posting|posted|post|book|entry)?date$/,
  description: /^(transaction|trans|txn)?(narrative|narration|description|particulars|particular|details|detail|remarks)$/,
  reference: /^(transaction|trans|txn|customer|bank|cheque|payment)?(reference|ref|refno|referenceno|referencenumber|number|no|id)$/,
  debit: /^(debits?|withdrawals?|moneyout|paidout|dr)(amount)?$/,
  credit: /^(credits?|deposits?|moneyin|paidin|cr)(amount)?$/,
  amount: /^(transaction|trans|txn)?amount$/,
  side: /^(drcr|crdr|debitcredit|creditdebit|type|transactiontype)$/,
  balance: /^(running|closing|book|ledger|account|available|cleared)?balance$/,
};
type Column = keyof typeof COLUMNS;

const norm = (h: string) => h.toLowerCase().replace(/\([^)]*\)/g, "").replace(/[^a-z]/g, "").replace(/(kes|ksh|kshs)$/, "");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "31/12/2026", "31-Dec-26", "31 December 2026", "2026-12-31 10:15" -> ISO date; null when it is not a date. */
export function readDate(raw: string): string | null {
  const s = raw.trim().replace(/[T\s]+\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm)?z?$/i, "");
  let y: number, m: number, d: number, x: RegExpExecArray | null;
  if ((x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) [y, m, d] = [+x[1], +x[2], +x[3]];
  else if ((x = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})$/.exec(s))) [d, m, y] = [+x[1], +x[2], +x[3]];
  else if ((x = /^(\d{1,2})[-/. ]?([A-Za-z]{3,9})[-/., ]*(\d{4}|\d{2})$/.exec(s))) [d, m, y] = [+x[1], MONTHS.indexOf(x[2].slice(0, 3).toLowerCase()) + 1, +x[3]];
  else return null;
  if (y < 100) y += 2000;
  const t = new Date(Date.UTC(y, m - 1, d));
  return m >= 1 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}

/** A balance may carry CR or DR; DR means overdrawn. */
function readBalance(raw: string | undefined): bigint | null {
  const m = /^(.*?)\s*(cr|dr)\.?$/i.exec(raw?.trim() ?? "");
  const v = parseAmount(m ? m[1] : raw);
  return v !== null && m?.[2].toLowerCase() === "dr" && v > 0n ? -v : v;
}

/** Keep enough of a payer's phone number to recognise it, not to call it. */
export const maskPhones = (s: string) => s.replace(/(?<!\d)(\+?254|0)([17]\d)\d{4}(\d{3})(?!\d)/g, "$1$2****$3");

const abs = (v: bigint) => (v < 0n ? -v : v);
const MAX_LINES = 3000;

export function readBankFile(text: string): BankFile {
  if (/^(PK|%PDF|\xD0\xCF)/.test(text) || text.includes("\u0000")) throw new Error("This is not a CSV file. Open the statement in Excel and use Save As > CSV.");
  const head = text.split(/\r?\n/).slice(0, 40).join("\n");
  const count = (c: string) => head.split(c).length;
  const delimiter = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0];
  const rows = parseCsv(text, delimiter);

  let h = -1;
  const at: Partial<Record<Column, number>> = {};
  for (let i = 0; i < Math.min(rows.length, 40) && h < 0; i++) {
    const cells = rows[i].map(norm);
    const found: Partial<Record<Column, number>> = {};
    for (const k of Object.keys(COLUMNS) as Column[]) { const c = cells.findIndex((x) => COLUMNS[k].test(x)); if (c >= 0) found[k] = c; }
    // The value date will do when it is the only one.
    if (found.date === undefined && cells.includes("valuedate")) found.date = cells.indexOf("valuedate");
    if (found.date !== undefined && ((found.debit !== undefined && found.credit !== undefined) || found.amount !== undefined)) { h = i; Object.assign(at, found); }
  }
  if (h < 0) throw new Error("The column headings were not found. The file needs a date column, and either debit and credit columns or an amount column.");

  // "Account number: 0123..." above the table.
  let last4: string | null = null;
  for (const r of rows.slice(0, h)) {
    const m = /(?:account|a\/c)\s*(?:no\.?|number|num)?[^0-9A-Za-z]*(\d{8,16})\b/i.exec(r.join(" "));
    if (m) { last4 = m[1].slice(-4); break; }
  }

  const cell = (r: string[], k: Column) => (at[k] === undefined ? "" : r[at[k]!] ?? "");
  const lines: (BankLine & { balance: bigint | null; row: number })[] = [];
  let openingRow: bigint | null = null, signed = false;
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i], n = i + 1, whole = r.join(" ").trim();
    const fail = (why: string): never => { throw new Error(`Row ${n}: ${why}`); };
    const read = <T,>(fn: () => T): T => { try { return fn(); } catch (e) { return fail((e as Error).message); } };
    if (/^\W*(opening balance|balance (b\/?f|brought forward)|b\/f)/i.test(cell(r, "description") || whole)) {
      openingRow = read(() => readBalance(cell(r, "balance"))) ?? openingRow;
      continue;
    }
    if (/^\W*(grand )?(total|closing balance|balance (c\/?f|carried forward)|c\/f)/i.test(cell(r, "description") || whole)) continue;

    const rawDate = cell(r, "date");
    const date = rawDate ? readDate(rawDate) : null;
    let amount: bigint | null = null;
    const hasMoney = [cell(r, "debit"), cell(r, "credit"), cell(r, "amount")].some((x) => /\d/.test(x));
    if (!date) {
      // A long description can wrap onto the next row; a footer has neither a date nor money.
      if (!hasMoney) {
        const more = cell(r, "description");
        if (!rawDate && more && lines.length) lines[lines.length - 1].description += ` ${more}`;
        continue;
      }
      if (!rawDate) fail("there is an amount but no date.");
      fail(/^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/.test(rawDate) ? `"${rawDate}" is not a day/month/year date.` : `"${rawDate}" is not a date.`);
    }
    if (at.debit !== undefined && at.credit !== undefined) {
      const dr = read(() => parseAmount(cell(r, "debit"))) ?? 0n, cr = read(() => parseAmount(cell(r, "credit"))) ?? 0n;
      if (dr !== 0n && cr !== 0n) fail("has both a debit and a credit.");
      amount = abs(cr) - abs(dr);
      signed = true;
    } else {
      const raw = cell(r, "amount"), m = /^(.*?)\s*(cr|dr)\.?$/i.exec(raw), side = (m?.[2] ?? cell(r, "side")).toLowerCase();
      const v = read(() => parseAmount(m ? m[1] : raw)) ?? 0n;
      if (/^(dr|debit|d$)/.test(side)) { amount = -abs(v); signed = true; }
      else if (/^(cr|credit|c$)/.test(side)) { amount = abs(v); signed = true; }
      else { amount = v; if (v < 0n) signed = true; }
    }
    if (!amount) continue;
    lines.push({ date: date!, description: cell(r, "description"), reference: cell(r, "reference") || null, amount,
      balance: read(() => readBalance(cell(r, "balance"))), row: n });
    if (lines.length > MAX_LINES) throw new Error(`The file has more than ${MAX_LINES.toLocaleString("en-KE")} lines. Load a shorter period.`);
  }
  if (!lines.length) throw new Error("No transactions were found under the headings.");
  if (!signed) throw new Error("The file does not show which amounts are money in and which are money out.");

  // Oldest first. The balances decide; without them, the dates do.
  const full = lines.every((l) => l.balance !== null);
  const breakAt = (x: typeof lines) => x.findIndex((l, i) => i > 0 && l.balance !== x[i - 1].balance! + l.amount);
  let ordered = lines, balanceNote: string | null = null;
  if (full) {
    const up = breakAt(lines), reversed = [...lines].reverse();
    if (up >= 0) {
      if (breakAt(reversed) < 0) ordered = reversed;
      else balanceNote = `The balance on row ${lines[up].row} does not follow from the row before it.`;
    }
  }
  if ((!full || balanceNote) && lines[0].date > lines[lines.length - 1].date) ordered = [...lines].reverse();
  const usable = full && !balanceNote;
  const opening = usable ? ordered[0].balance! - ordered[0].amount : null;
  if (usable && openingRow !== null && openingRow !== opening) balanceNote = "The opening balance in the file does not lead to the first line.";
  const ok = usable && !balanceNote;
  return {
    lines: ordered.map((l) => ({ date: l.date, description: maskPhones(l.description.replace(/\s+/g, " ").trim()).slice(0, 500), reference: l.reference ? maskPhones(l.reference).slice(0, 100) : null, amount: l.amount })),
    opening: ok ? opening : null, closing: ok ? ordered[ordered.length - 1].balance : null, balanceNote, last4,
  };
}
