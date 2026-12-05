import type { Tx } from "@/lib/db";
import { can, type Principal } from "@/lib/rbac/authz";
import type { AccountType } from "./catalog";

export type Entity = { id: string; name: string; code: string; reporting_org_unit_id: string | null; accounting_basis: string | null; fy_start_month: number | null };

/**
 * A permission covers a set of books when the grant is diocese-wide, scoped
 * to that financial entity, or scoped to an org unit that covers the unit
 * the entity reports to. Diocesan READ never implies posting rights.
 */
export const canOnEntity = (p: Principal, permission: string, e: Pick<Entity, "id" | "reporting_org_unit_id">) =>
  can(p, permission, { financialEntityId: e.id }) || (!!e.reporting_org_unit_id && can(p, permission, { orgUnitId: e.reporting_org_unit_id }));

export async function entitiesFor(tx: Tx, p: Principal, permission = "accounting.journal.view"): Promise<Entity[]> {
  const all = await tx<Entity[]>`
    SELECT id, name, code, reporting_org_unit_id, accounting_basis, fy_start_month FROM financial_entities
     WHERE status = 'active' ORDER BY CASE entity_type WHEN 'diocesan_curia' THEN 0 ELSE 1 END, name`;
  return all.filter((e) => canOnEntity(p, permission, e));
}

export type AccountRow = {
  id: string; code: string; name: string; account_type: AccountType; subtype: string; parent_id: string | null; is_postable: boolean;
  description: string | null; external_source: string | null; external_ref: string | null; status: string;
  debit_minor: string; credit_minor: string; entries: number;
};

/** Accounts of one set of books with posted totals up to `asOf` (inclusive). */
export async function accountsWithTotals(tx: Tx, entityId: string, asOf: string, from?: string): Promise<AccountRow[]> {
  return tx<AccountRow[]>`
    SELECT a.id, a.code, a.name, a.account_type, a.subtype, a.parent_id, a.is_postable, a.description, a.external_source, a.external_ref, a.status,
           coalesce(t.dr, 0)::text AS debit_minor, coalesce(t.cr, 0)::text AS credit_minor, coalesce(t.n, 0)::int AS entries
      FROM ledger_accounts a
      LEFT JOIN (
        SELECT l.account_id, sum(l.debit_minor) AS dr, sum(l.credit_minor) AS cr, count(*) AS n
          FROM journal_lines l JOIN journals j ON j.id = l.journal_id
         WHERE j.financial_entity_id = ${entityId} AND j.status = 'posted' AND j.journal_date <= ${asOf}::date
           AND (${from ?? null}::date IS NULL OR j.journal_date >= ${from ?? null}::date)
         GROUP BY l.account_id) t ON t.account_id = a.id
     WHERE a.financial_entity_id = ${entityId}
     ORDER BY a.code`;
}

export async function postableAccounts(tx: Tx, entityId: string) {
  return tx<{ id: string; code: string; name: string; account_type: AccountType }[]>`
    SELECT id, code, name, account_type FROM ledger_accounts
     WHERE financial_entity_id = ${entityId} AND status = 'active' AND is_postable ORDER BY code`;
}

export type JournalRow = {
  id: string; number: string | null; journal_date: string; source_module: string; source_record_id: string | null; memo: string; evidence_ref: string | null; status: string;
  reversal_of: string | null; reversed_by: string | null; created_by: string; created_by_name: string | null; posted_by_name: string | null;
  submitted_by_name: string | null; posted_at: Date | null; submitted_at: Date | null; created_at: Date; returned_note: string | null;
  total_minor: string; lines: number; period_name: string | null;
};

export async function listJournals(tx: Tx, entityId: string, opts: { status?: string; id?: string; limit?: number } = {}): Promise<JournalRow[]> {
  return tx<JournalRow[]>`
    SELECT j.id, j.number, j.journal_date::text, j.source_module, j.source_record_id, j.memo, j.evidence_ref, j.status, j.reversal_of, j.reversed_by,
           j.created_by, cu.display_name AS created_by_name, pu.display_name AS posted_by_name, su.display_name AS submitted_by_name,
           j.posted_at, j.submitted_at, j.created_at, j.returned_note,
           coalesce((SELECT sum(debit_minor) FROM journal_lines l WHERE l.journal_id = j.id), 0)::text AS total_minor,
           (SELECT count(*)::int FROM journal_lines l WHERE l.journal_id = j.id) AS lines,
           p.name AS period_name
      FROM journals j
      LEFT JOIN users cu ON cu.id = j.created_by
      LEFT JOIN users pu ON pu.id = j.posted_by
      LEFT JOIN users su ON su.id = j.submitted_by
      LEFT JOIN accounting_periods p ON p.id = j.period_id
     WHERE j.financial_entity_id = ${entityId}
       AND (${opts.status ?? null}::text IS NULL OR j.status = ${opts.status ?? null}::text)
       AND (${opts.id ?? null}::uuid IS NULL OR j.id = ${opts.id ?? null}::uuid)
     ORDER BY (j.status IN ('draft','submitted')) DESC, j.journal_date DESC, j.created_at DESC
     LIMIT ${opts.limit ?? 200}`;
}

export type JournalLineRow = {
  id: string; line_no: number; account_id: string; code: string; name: string; account_type: AccountType;
  debit_minor: string; credit_minor: string; fund_id: string | null; fund: string | null; org_unit_id: string | null; org_unit: string | null; description: string | null;
};
export async function journalLines(tx: Tx, journalId: string) {
  return tx<JournalLineRow[]>`
    SELECT l.id, l.line_no, l.account_id, a.code, a.name, a.account_type, l.debit_minor::text, l.credit_minor::text,
           l.fund_id, f.name AS fund, l.org_unit_id, ou.name AS org_unit, l.description
      FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
      LEFT JOIN funds f ON f.id = l.fund_id LEFT JOIN org_units ou ON ou.id = l.org_unit_id
     WHERE l.journal_id = ${journalId} ORDER BY l.line_no`;
}

export type PeriodRow = {
  id: string; name: string; fiscal_year: number; start_date: string; end_date: string; status: string; closed_at: Date | null;
  closed_by_name: string | null; posted: number; pending: number;
};
export async function listPeriods(tx: Tx, entityId: string) {
  return tx<PeriodRow[]>`
    SELECT p.id, p.name, p.fiscal_year, p.start_date::text, p.end_date::text, p.status, p.closed_at, u.display_name AS closed_by_name,
           (SELECT count(*)::int FROM journals j WHERE j.period_id = p.id AND j.status = 'posted') AS posted,
           (SELECT count(*)::int FROM journals j WHERE j.financial_entity_id = p.financial_entity_id AND j.status IN ('draft','submitted')
              AND j.journal_date BETWEEN p.start_date AND p.end_date) AS pending
      FROM accounting_periods p LEFT JOIN users u ON u.id = p.closed_by
     WHERE p.financial_entity_id = ${entityId}
     ORDER BY p.start_date DESC`;
}

export async function periodFor(tx: Tx, entityId: string, date: string) {
  const [p] = await tx<{ id: string; name: string; status: string }[]>`
    SELECT id, name, status FROM accounting_periods WHERE financial_entity_id = ${entityId} AND ${date}::date BETWEEN start_date AND end_date`;
  return p ?? null;
}

export async function fundsAndUnits(tx: Tx, entityId: string) {
  const [funds, units] = await Promise.all([
    tx<{ id: string; name: string; restriction: string }[]>`SELECT id, name, restriction FROM funds WHERE financial_entity_id = ${entityId} AND status = 'active' ORDER BY name`,
    tx<{ id: string; name: string }[]>`
      SELECT DISTINCT ou.id, ou.name FROM org_unit_financial_entities m JOIN org_units ou ON ou.id = m.org_unit_id
       WHERE m.financial_entity_id = ${entityId} AND (m.valid_to IS NULL OR m.valid_to > current_date) ORDER BY ou.name`,
  ]);
  return { funds, units };
}
