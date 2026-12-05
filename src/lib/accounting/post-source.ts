import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/actions-util";
import { periodFor } from "@/lib/accounting/queries";
import { nextJournalNumber } from "@/lib/accounting/numbering";
import type { JLine, Mapping } from "@/lib/collections/posting";

/** The books' posting mappings for a module, on active postable accounts only. */
export async function mappingsFor(tx: Tx, entityId: string, module: string) {
  return tx<Mapping[]>`
    SELECT m.mapping_key AS key, m.account_id AS "accountId", m.fund_id AS "fundId" FROM posting_mappings m
      JOIN ledger_accounts a ON a.id = m.account_id AND a.status = 'active' AND a.is_postable
     WHERE m.financial_entity_id = ${entityId} AND m.source_module = ${module}`;
}

/**
 * Write a module's journal and post it at once (no maker-checker: the source record was already
 * approved and paid or settled by separate people). The period must be open.
 */
export async function postSourceJournal(tx: Tx, j: { entityId: string; entityName: string; date: string; module: string; recordId: string;
  memo: string; evidence: string | null; lines: JLine[]; userId: string }) {
  const period = await periodFor(tx, j.entityId, j.date);
  if (!period) throw new UserError(`${j.entityName} has no accounting period for ${j.date}. The accountant opens the financial year under Accounting > Close & statements.`);
  if (period.status !== "open") throw new UserError(`${period.name} is closed in ${j.entityName}.`);
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, source_record_id, memo, evidence_ref, status, created_by)
    VALUES (app_tenant_id(), ${j.entityId}, ${j.date}, ${j.module}, ${j.recordId}, ${j.memo.slice(0, 500)}, ${j.evidence}, 'draft', ${j.userId}) RETURNING id`;
  for (const [i, l] of j.lines.entries()) {
    await tx`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor, fund_id, org_unit_id, description)
             VALUES (app_tenant_id(), ${j.entityId}, ${row.id}, ${i + 1}, ${l.accountId}, ${l.debit.toString()}, ${l.credit.toString()},
                     ${l.fundId}, ${l.orgUnitId}, ${l.description})`;
  }
  const number = await nextJournalNumber(tx, j.entityId, j.date);
  await tx`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = ${j.userId} WHERE id = ${row.id}`;
  await tx`UPDATE journals SET status = 'posted', posted_at = now(), posted_by = ${j.userId}, period_id = ${period.id}, number = ${number} WHERE id = ${row.id}`;
  return { id: row.id, number };
}
