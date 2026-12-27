import type { Tx } from "@/lib/db";
import type { XJournal } from "./quickbooks-export";

/** Posted journals of one set of books between two dates, with who each invoice or payment was for. */
export async function journalsForExport(tx: Tx, entityId: string, from: string, to: string): Promise<XJournal[]> {
  const rows = await tx<{ number: string; date: string; memo: string; party: string | null; side: string | null; account: string; subtype: string; debit: string; credit: string; line: string | null }[]>`
    WITH RECURSIVE path AS (
      SELECT id, name::text AS full_name FROM ledger_accounts WHERE financial_entity_id = ${entityId} AND parent_id IS NULL
      UNION ALL SELECT a.id, p.full_name || ':' || a.name FROM ledger_accounts a JOIN path p ON p.id = a.parent_id
    )
    SELECT j.number, j.journal_date::text AS date, j.memo, coalesce(i.party_name, y.party_name) AS party, coalesce(i.side, y.side) AS side,
           CASE WHEN a.external_source LIKE 'quickbooks%' AND a.external_ref IS NOT NULL THEN a.external_ref ELSE p.full_name END AS account,
           a.subtype, l.debit_minor::text AS debit, l.credit_minor::text AS credit, l.description AS line
      FROM journals j JOIN journal_lines l ON l.journal_id = j.id JOIN ledger_accounts a ON a.id = l.account_id JOIN path p ON p.id = a.id
      LEFT JOIN invoices i ON j.source_module IN ('receivables','payables') AND i.id = j.source_record_id
      LEFT JOIN invoice_payments y ON j.source_module IN ('receivables','payables') AND y.id = j.source_record_id
     WHERE j.financial_entity_id = ${entityId} AND j.status = 'posted' AND j.journal_date BETWEEN ${from}::date AND ${to}::date
     ORDER BY j.journal_date, j.number, l.line_no`;
  const out = new Map<string, XJournal>();
  for (const r of rows) {
    const j = out.get(r.number) ?? { number: r.number, date: r.date, memo: r.memo, party: r.party, partyKind: r.side === "receivable" ? "customer" as const : r.side === "payable" ? "supplier" as const : null, lines: [] };
    j.lines.push({ account: r.account, subtype: r.subtype, debit: BigInt(r.debit), credit: BigInt(r.credit), memo: r.line ?? "" });
    out.set(r.number, j);
  }
  return [...out.values()];
}
