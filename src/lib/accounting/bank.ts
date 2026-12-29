import type { Tx } from "@/lib/db";
import { can, entityFilter, type Principal } from "@/lib/rbac/authz";
import type { MatchEntry } from "./bank-match";

/** Bank statements: what each account holds, what is matched, and whether the books agree with the bank. */
export const BANK_VIEW = "accounting.bank_statement.view", BANK_CREATE = "accounting.bank_statement.create", BANK_APPROVE = "accounting.bank_statement.approve";
export const BANK_PATH = "/accounting/cash-bank";

export type StatementStatus = "open" | "submitted" | "reconciled" | "withdrawn";
export const STATEMENT_STATUS: Record<StatementStatus, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  open: { label: "Being matched", tone: "ocean" }, submitted: { label: "Waiting for sign-off", tone: "amber" },
  reconciled: { label: "Signed off", tone: "mint" }, withdrawn: { label: "Withdrawn", tone: "grey" },
};

export type BankAccount = { id: string; label: string; bank_name: string; account_last4: string; ledger_account_id: string; ledger: string; book_minor: string;
  last_to: string | null; last_closing: string | null; last_id: string | null; last_status: StatementStatus | null };

export async function bankAccounts(tx: Tx, entityId: string, today: string) {
  return tx<BankAccount[]>`
    SELECT b.id, b.label, b.bank_name, b.account_last4, b.ledger_account_id, a.code || ' ' || a.name AS ledger,
           (SELECT coalesce(sum(l.debit_minor - l.credit_minor), 0)::text FROM journal_lines l JOIN journals j ON j.id = l.journal_id
             WHERE l.account_id = a.id AND j.status = 'posted' AND j.journal_date <= ${today}::date) AS book_minor,
           s.to_date::text AS last_to, s.closing_minor::text AS last_closing, s.id AS last_id, s.status AS last_status
      FROM registration_bank_accounts b JOIN ledger_accounts a ON a.id = b.ledger_account_id
      LEFT JOIN LATERAL (SELECT * FROM bank_statements s WHERE s.bank_account_id = b.id AND s.status <> 'withdrawn' ORDER BY s.to_date DESC LIMIT 1) s ON true
     WHERE b.financial_entity_id = ${entityId} ORDER BY b.label`;
}

export type Statement = {
  id: string; financial_entity_id: string; entity: string; reporting_org_unit_id: string | null; bank_account_id: string; ledger_account_id: string; account: string; bank_name: string; account_last4: string;
  from_date: string; to_date: string; opening_minor: string; closing_minor: string; file_name: string; status: StatementStatus; created_by: string; creator: string | null; created_at: Date;
  submitted_by: string | null; submitter: string | null; submitted_at: Date | null; returned_note: string | null; reconciler: string | null; reconciled_at: Date | null; book_minor: string | null;
  withdrawn_reason: string | null; lines: number; matched: number;
};

export async function statements(tx: Tx, p: Principal, o: { entityId?: string; id?: string; status?: StatementStatus; limit?: number } = {}) {
  const f = entityFilter(p, BANK_VIEW);
  if (!f.any) return [];
  return tx<Statement[]>`
    SELECT s.id, s.financial_entity_id, e.name AS entity, e.reporting_org_unit_id, s.bank_account_id, b.ledger_account_id, b.label AS account, b.bank_name, b.account_last4,
           s.from_date::text, s.to_date::text, s.opening_minor::text, s.closing_minor::text, s.file_name, s.status, s.created_by, cu.display_name AS creator, s.created_at,
           s.submitted_by, su.display_name AS submitter, s.submitted_at, s.returned_note, ru.display_name AS reconciler, s.reconciled_at, s.book_minor::text, s.withdrawn_reason,
           (SELECT count(*)::int FROM bank_statement_lines l WHERE l.statement_id = s.id) AS lines,
           (SELECT count(DISTINCT m.statement_line_id)::int FROM bank_matches m JOIN bank_statement_lines l ON l.id = m.statement_line_id WHERE l.statement_id = s.id AND m.removed_at IS NULL) AS matched
      FROM bank_statements s JOIN registration_bank_accounts b ON b.id = s.bank_account_id JOIN financial_entities e ON e.id = s.financial_entity_id
      LEFT JOIN users cu ON cu.id = s.created_by LEFT JOIN users su ON su.id = s.submitted_by LEFT JOIN users ru ON ru.id = s.reconciled_by
     WHERE (${f.all} OR e.reporting_org_unit_id = ANY(${f.units}::uuid[]) OR e.id = ANY(${f.entities}::uuid[]))
       AND (${o.entityId ?? null}::uuid IS NULL OR s.financial_entity_id = ${o.entityId ?? null}::uuid)
       AND (${o.id ?? null}::uuid IS NULL OR s.id = ${o.id ?? null}::uuid)
       AND (${o.status ?? null}::text IS NULL OR s.status = ${o.status ?? null}::text)
     ORDER BY s.to_date DESC, s.created_at DESC LIMIT ${o.limit ?? 60}`;
}

export function statementActions(p: Principal, s: Pick<Statement, "status" | "financial_entity_id" | "reporting_org_unit_id" | "created_by" | "submitted_by">) {
  const may = (perm: string) => can(p, perm, { financialEntityId: s.financial_entity_id }) || (!!s.reporting_org_unit_id && can(p, perm, { orgUnitId: s.reporting_org_unit_id }));
  const prepare = may(BANK_CREATE);
  return {
    edit: s.status === "open" && prepare,
    recall: s.status === "submitted" && prepare && s.submitted_by === p.userId,
    decide: s.status === "submitted" && may(BANK_APPROVE) && s.submitted_by !== p.userId && s.created_by !== p.userId,
  };
}

export type StatementLine = { id: string; line_no: number; line_date: string; description: string; reference: string | null; amount_minor: string;
  /** A journal written from this line that is not posted yet. */
  waiting_journal: string | null; waiting_status: string | null;
  matches: { entry: string; journal: string; number: string; date: string; memo: string; amount: string }[] };

export async function statementLines(tx: Tx, statementId: string) {
  return tx<StatementLine[]>`
    SELECT l.id, l.line_no, l.line_date::text, l.description, l.reference, l.amount_minor::text, w.id AS waiting_journal, w.status AS waiting_status,
           coalesce((SELECT json_agg(json_build_object('entry', jl.id, 'journal', j.id, 'number', j.number, 'date', j.journal_date::text, 'memo', j.memo, 'amount', (jl.debit_minor - jl.credit_minor)::text) ORDER BY j.journal_date, j.number)
                       FROM bank_matches m JOIN journal_lines jl ON jl.id = m.journal_line_id JOIN journals j ON j.id = jl.journal_id
                      WHERE m.statement_line_id = l.id AND m.removed_at IS NULL), '[]'::json) AS matches
      FROM bank_statement_lines l
      LEFT JOIN LATERAL (SELECT id, status FROM journals j WHERE j.source_record_id = l.id AND j.source_module = 'manual' AND j.status IN ('draft','submitted') LIMIT 1) w ON true
     WHERE l.statement_id = ${statementId} ORDER BY l.line_no`;
}

/** An unmatched entry on the bank account. `early`: from before the first statement; `open_at_start`: marked as not yet through the bank then. */
export type Entry = { id: string; journal: string; number: string; date: string; memo: string; evidence: string | null; amount_minor: string; for_line: string | null; early: boolean; open_at_start: boolean };

/**
 * Entries still without a bank line, newest first. An entry and its reversal cancel out, so a pair with
 * neither side matched is left out once both are dated within the statement.
 */
export async function unmatchedEntries(tx: Tx, s: Pick<Statement, "bank_account_id" | "ledger_account_id" | "to_date">) {
  return tx<Entry[]>`
    WITH start AS (SELECT min(from_date) AS d FROM bank_statements WHERE bank_account_id = ${s.bank_account_id} AND status <> 'withdrawn')
    SELECT l.id, j.id AS journal, j.number, j.journal_date::text AS date, j.memo, concat_ws(' ', j.evidence_ref, l.description) AS evidence, (l.debit_minor - l.credit_minor)::text AS amount_minor,
           CASE WHEN j.source_module = 'manual' THEN j.source_record_id END AS for_line, j.journal_date < start.d AS early,
           EXISTS (SELECT 1 FROM bank_opening_items o WHERE o.journal_line_id = l.id AND o.removed_at IS NULL) AS open_at_start
      FROM start, journal_lines l JOIN journals j ON j.id = l.journal_id AND j.status = 'posted'
     WHERE l.account_id = ${s.ledger_account_id}
       AND j.journal_date BETWEEN start.d - 190 AND ${s.to_date}::date + 31
       AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.journal_line_id = l.id AND m.removed_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM journals c WHERE c.id = coalesce(j.reversed_by, j.reversal_of) AND c.status = 'posted'
                          AND greatest(c.journal_date, j.journal_date) <= ${s.to_date}::date AND (c.journal_date < start.d) = (j.journal_date < start.d)
                          AND NOT EXISTS (SELECT 1 FROM journal_lines cl JOIN bank_matches m ON m.journal_line_id = cl.id AND m.removed_at IS NULL
                                           WHERE cl.journal_id = c.id AND cl.account_id = l.account_id))
     ORDER BY j.journal_date DESC, j.number DESC`;
}
export const toMatchEntry = (e: Entry): MatchEntry => ({ id: e.id, date: e.date, text: `${e.number} ${e.evidence ?? ""} ${e.memo}`, amount: BigInt(e.amount_minor), forLine: e.for_line });

/**
 * Do the books agree with the bank on the statement's last day?
 *   difference = the bank's closing balance less what the books say has gone through the bank.
 * `later`: on the bank's side by then, but dated afterwards in the books (the month was already closed).
 * The difference is made of lines still to match, here and on `earlier` statements, and `gap`: a disagreement from before the first statement.
 */
export async function proof(tx: Tx, s: Pick<Statement, "id" | "ledger_account_id" | "to_date" | "closing_minor">) {
  const [r] = await tx<{ book: string; cleared: string; unmatched: string; earlier: string; later: string }[]>`
    SELECT (SELECT coalesce(sum(l.debit_minor - l.credit_minor), 0)::text FROM journal_lines l JOIN journals j ON j.id = l.journal_id
             WHERE l.account_id = ${s.ledger_account_id} AND j.status = 'posted' AND j.journal_date <= ${s.to_date}::date) AS book,
           bank_cleared_minor(${s.id})::text AS cleared,
           (SELECT coalesce(sum(jl.debit_minor - jl.credit_minor), 0)::text FROM bank_matches m JOIN bank_statement_lines l ON l.id = m.statement_line_id
              JOIN bank_statements ms ON ms.id = l.statement_id JOIN journal_lines jl ON jl.id = m.journal_line_id JOIN journals j ON j.id = jl.journal_id
             WHERE jl.account_id = ${s.ledger_account_id} AND m.removed_at IS NULL AND ms.to_date <= ${s.to_date}::date AND j.journal_date > ${s.to_date}::date) AS later,
           (SELECT coalesce(sum(l.amount_minor), 0)::text FROM bank_statement_lines l WHERE l.statement_id = ${s.id}
               AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.statement_line_id = l.id AND m.removed_at IS NULL)) AS unmatched,
           (SELECT coalesce(sum(l.amount_minor), 0)::text FROM bank_statement_lines l JOIN bank_statements p ON p.id = l.statement_id AND p.status <> 'withdrawn'
             WHERE p.to_date < ${s.to_date}::date AND p.bank_account_id = (SELECT bank_account_id FROM bank_statements WHERE id = ${s.id})
               AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.statement_line_id = l.id AND m.removed_at IS NULL)) AS earlier`;
  const book = BigInt(r.book), cleared = BigInt(r.cleared), closing = BigInt(s.closing_minor), unmatched = BigInt(r.unmatched), later = BigInt(r.later), earlier = BigInt(r.earlier);
  return { book, cleared, closing, unmatched, earlier, later, waiting: book + later - cleared, difference: closing - cleared, gap: closing - cleared - unmatched - earlier };
}
