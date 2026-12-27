/**
 * Posted journals as files QuickBooks imports (pure).
 *  - Online: CSV, one row per line. Rows sharing a Journal No. make one entry. Receivable and payable lines
 *    need a Name. QuickBooks takes fewer than 1,000 rows a file, so longer exports are split between journals.
 *  - Desktop: IIF, TRNS / SPL / ENDTRNS, positive for debits and negative for credits.
 * Accounts are named the way QuickBooks names them ("Parent:Child") when they came from there.
 */
import { csvCell } from "@/lib/csv";

export type XLine = { account: string; subtype: string; debit: bigint; credit: bigint; memo: string };
export type XJournal = { number: string; date: string; memo: string; party: string | null; partyKind: "customer" | "supplier" | null; lines: XLine[] };
export const MAX_ROWS = 990;

const amt = (v: bigint) => `${v / 100n}.${String(v % 100n).padStart(2, "0")}`;
const dmy = (iso: string) => iso.split("-").reverse().join("/");
const named = (l: XLine) => l.subtype === "receivable" || l.subtype === "payable";

/** Whole journals per file, never one entry over two files. */
export function splitJournals(js: XJournal[], max = MAX_ROWS): XJournal[][] {
  const out: XJournal[][] = [];
  let cur: XJournal[] = [], n = 0;
  for (const j of js) {
    if (cur.length && n + j.lines.length > max) { out.push(cur); cur = []; n = 0; }
    cur.push(j); n += j.lines.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

export function toOnlineCsv(js: XJournal[]): string {
  const rows = [["Journal No", "Journal Date", "Account", "Debits", "Credits", "Description", "Name", "Memo"]];
  for (const j of js) for (const l of j.lines) {
    rows.push([j.number, dmy(j.date), l.account, l.debit ? amt(l.debit) : "", l.credit ? amt(l.credit) : "", l.memo || j.memo, named(l) ? j.party ?? "" : "", j.memo]);
  }
  return "\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** IIF is tab-separated and has no quoting, so tabs, line breaks and quotes are removed from text. */
export function toDesktopIif(js: XJournal[]): string {
  const clean = (s: string) => s.replace(/[\t\r\n"]+/g, " ").trim();
  const us = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
  const cols = ["TRNSTYPE", "DATE", "ACCNT", "NAME", "AMOUNT", "DOCNUM", "MEMO"];
  const out = [["!TRNS", ...cols], ["!SPL", ...cols], ["!ENDTRNS"]];
  for (const j of js) {
    j.lines.forEach((l, i) => {
      const v = l.debit - l.credit;
      out.push([i === 0 ? "TRNS" : "SPL", "GENERAL JOURNAL", us(j.date), clean(l.account), named(l) ? clean(j.party ?? "") : "", v < 0n ? `-${amt(-v)}` : amt(v), clean(j.number), clean(l.memo || j.memo)]);
    });
    out.push(["ENDTRNS"]);
  }
  return out.map((r) => r.join("\t")).join("\r\n") + "\r\n";
}

/** QuickBooks refuses receivable and payable lines without a name, or two such accounts in one entry. */
export const blockers = (js: XJournal[]) => js.filter((j) => { const n = new Set(j.lines.filter(named).map((l) => l.account)).size; return n > 1 || (n === 1 && !j.party); }).map((j) => j.number);
