import type { Sql } from "postgres";

/**
 * Demo: last month's bank statement for St. Joseph, loaded and waiting to be matched. It is made from the
 * parish's own ledger, plus a bank charge that is not in the books yet. Does nothing if a statement exists.
 */
export async function seedBank(tx: Sql, tenantId: string) {
  const [b] = await tx<{ id: string; fe: string; ledger: string; maker: string; from: string; to: string }[]>`
    SELECT b.id, b.financial_entity_id AS fe, b.ledger_account_id AS ledger, u.id AS maker,
           (date_trunc('month', current_date) - interval '1 month')::date::text AS "from", (date_trunc('month', current_date) - interval '1 day')::date::text AS "to"
      FROM registration_bank_accounts b JOIN financial_entities e ON e.id = b.financial_entity_id AND e.code = 'FE-SJ'
      JOIN users u ON u.tenant_id = b.tenant_id AND lower(u.email) = 'accounts.stjoseph@mwangaza.demo'
     WHERE b.tenant_id = ${tenantId} AND NOT EXISTS (SELECT 1 FROM bank_statements s WHERE s.bank_account_id = b.id)`;
  if (!b) return 0;
  const [open] = await tx<{ n: string }[]>`
    SELECT coalesce(sum(l.debit_minor - l.credit_minor), 0)::text AS n FROM journal_lines l JOIN journals j ON j.id = l.journal_id AND j.status = 'posted'
     WHERE l.account_id = ${b.ledger} AND j.journal_date < ${b.from}::date`;
  const entries = await tx<{ date: string; memo: string; evidence: string | null; amount: string }[]>`
    SELECT least(j.journal_date + 1, ${b.to}::date)::text AS date, j.memo, j.evidence_ref AS evidence, (l.debit_minor - l.credit_minor)::text AS amount
      FROM journal_lines l JOIN journals j ON j.id = l.journal_id AND j.status = 'posted'
     WHERE l.account_id = ${b.ledger} AND j.journal_date BETWEEN ${b.from}::date AND ${b.to}::date ORDER BY j.journal_date, j.number`;
  const lines = [...entries.map((e) => ({ date: e.date, description: `${BigInt(e.amount) > 0n ? "DEPOSIT" : "PAYMENT"} ${e.memo}`.toUpperCase().slice(0, 500), reference: e.evidence?.slice(0, 100) ?? null, amount: e.amount })),
    { date: b.to, description: "MONTHLY ACCOUNT CHARGES", reference: null, amount: "-185000" }];
  const closing = lines.reduce((a, l) => a + BigInt(l.amount), BigInt(open.n));
  const [s] = await tx<{ id: string }[]>`
    INSERT INTO bank_statements (tenant_id, financial_entity_id, bank_account_id, from_date, to_date, opening_minor, closing_minor, file_name, file_sha256, created_by)
    VALUES (${tenantId}, ${b.fe}, ${b.id}, ${b.from}, ${b.to}, ${open.n}, ${closing.toString()}, 'demo-statement.csv', encode(sha256('demo-statement'::bytea), 'hex'), ${b.maker}) RETURNING id`;
  for (const [i, l] of lines.entries()) {
    await tx`INSERT INTO bank_statement_lines (tenant_id, statement_id, line_no, line_date, description, reference, amount_minor)
             VALUES (${tenantId}, ${s.id}, ${i + 1}, ${l.date}, ${l.description}, ${l.reference}, ${l.amount})`;
  }
  return lines.length;
}
