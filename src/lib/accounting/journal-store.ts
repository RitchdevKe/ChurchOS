import type { Tx } from "@/lib/db";
import type { Line } from "./journal";

/** Save a journal as a draft, or submitted for approval. `sourceId`: the record it was written from. */
export async function insertJournal(tx: Tx, userId: string, entityId: string, j: {
  date: string; source: string; memo: string; evidence: string | null; lines: Line[]; submit: boolean; reversalOf?: string; sourceId?: string;
}) {
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, source_record_id, memo, evidence_ref, status, reversal_of, created_by)
    VALUES (app_tenant_id(), ${entityId}, ${j.date}, ${j.source}, ${j.sourceId ?? null}, ${j.memo}, ${j.evidence}, 'draft', ${j.reversalOf ?? null}, ${userId})
    RETURNING id`;
  // Lines go in while it is a draft (the database refuses them later), then it is submitted.
  await writeLines(tx, entityId, row.id, j.lines);
  if (j.submit) await tx`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = ${userId} WHERE id = ${row.id}`;
  return row.id;
}

export async function writeLines(tx: Tx, entityId: string, journalId: string, lines: Line[]) {
  await tx`DELETE FROM journal_lines WHERE journal_id = ${journalId}`;
  for (const [i, l] of lines.entries()) {
    await tx`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor, fund_id, org_unit_id, description)
             VALUES (app_tenant_id(), ${entityId}, ${journalId}, ${i + 1}, ${l.accountId}, ${l.debit.toString()}, ${l.credit.toString()}, ${l.fundId}, ${l.orgUnitId}, ${l.description})`;
  }
}
