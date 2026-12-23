import type { Tx } from "@/lib/db";
import { can, entityFilter, type Principal } from "@/lib/rbac/authz";
import { collectionRecords, dashboardBooks, dashboardUnitScope, dashboardView, journalView } from "@/lib/dashboard-overview";

export const verificationStages = {
  submitted: "To verify",
  verified: "Verified, to post",
  returned: "Returned for correction",
} as const;

export const approvalKinds = {
  journal: { label: "Accounting journal", permission: journalView },
  budget: { label: "Finance budget", permission: "finance.budget.view" },
  trip: { label: "Fleet trip", permission: "fleet.trip.view" },
  welfare: { label: "Welfare expense" },
} as const;

export function mayViewWelfareQueue(p: Principal) {
  return can(p, "welfare.study.view") || can(p, "welfare.health.view");
}

export function collectionQueueRows(tx: Tx, p: Principal, today: string) {
  return tx`
    SELECT c.id, c.status AS stage, c.label, c.unit, c.owner, b.service AS detail,
           CASE c.status WHEN 'verified' THEN b.verified_at WHEN 'returned' THEN coalesce(
             (SELECT max(e.created_at) FROM collection_batch_events e WHERE e.batch_id = c.id AND e.to_status = 'returned'),
             b.updated_at)
                ELSE b.submitted_at END AS since,
           c.amount::text, '/finance/collections/' || c.id AS href
      FROM (${collectionRecords(tx, p, today, null, Object.keys(verificationStages))}) c
      JOIN collection_batches b ON b.id = c.id`;
}

export function pendingApprovals(tx: Tx, p: Principal) {
  const trips = dashboardUnitScope(p, approvalKinds.trip.permission);
  const dash = entityFilter(p, dashboardView);
  const education = entityFilter(p, "welfare.study.view");
  const health = entityFilter(p, "welfare.health.view");
  return tx`
    SELECT j.id, 'journal' AS stage, j.memo AS label, e.name AS unit,
           maker.display_name AS owner, 'Submitted journal' AS detail,
           coalesce(j.submitted_at, j.created_at) AS since, NULL::text AS amount,
           '/accounting/journals/' || j.id AS href
      FROM journals j JOIN financial_entities e ON e.id = j.financial_entity_id
      LEFT JOIN users maker ON maker.id = j.created_by
     WHERE j.status = 'submitted' AND e.id IN (${dashboardBooks(tx, p, journalView, false)})
    UNION ALL
    SELECT b.id, 'budget', f.name, e.name, maker.display_name,
           period.name || ' · ' || a.code || ' ' || a.name, b.created_at, b.limit_minor::text,
           '/finance/budgets?fe=' || b.financial_entity_id || '#budget-' || b.id
      FROM expense_budgets b JOIN financial_entities e ON e.id = b.financial_entity_id
      JOIN accounting_periods period ON period.id = b.period_id
      JOIN funds f ON f.id = b.fund_id JOIN ledger_accounts a ON a.id = b.account_id
      JOIN users maker ON maker.id = b.owner_id
     WHERE b.approved_by IS NULL AND e.id IN (${dashboardBooks(tx, p, approvalKinds.budget.permission)})
    UNION ALL
    SELECT t.id, 'trip', t.number, o.name, maker.display_name, t.destination, t.requested_at, NULL::text,
           '/fleet/trips/' || t.id
      FROM trips t JOIN org_units o ON o.id = t.org_unit_id LEFT JOIN users maker ON maker.id = t.requested_by
     WHERE t.status IN ('requested','hod_approved') AND (${trips}::uuid[] IS NULL OR t.org_unit_id = ANY(${trips}::uuid[]))
    UNION ALL
    SELECT w.id, 'welfare', w.number, o.name, maker.display_name,
           CASE w.domain WHEN 'education' THEN 'Education expense' ELSE 'Health expense' END,
           w.requested_at, w.amount_kes_minor::text, '/welfare/expenses/' || w.id
      FROM welfare_expenses w JOIN org_units o ON o.id = w.org_unit_id
      LEFT JOIN users maker ON maker.id = w.requested_by
     WHERE w.status = 'requested'
       AND (${dash.all} OR w.org_unit_id = ANY(${dash.units}::uuid[]) OR w.financial_entity_id = ANY(${dash.entities}::uuid[]))
       AND ((w.domain = 'education' AND (${education.all} OR w.org_unit_id = ANY(${education.units}::uuid[])
            OR w.financial_entity_id = ANY(${education.entities}::uuid[])))
         OR (w.domain = 'health' AND (${health.all} OR w.org_unit_id = ANY(${health.units}::uuid[])
            OR w.financial_entity_id = ANY(${health.entities}::uuid[]))))`;
}

export type QueueRow = {
  id: string; stage: string; label: string; unit: string; owner: string | null;
  detail: string; since: string | null; amount: string | null; href: string;
};

export const queuePageSize = 30;

export async function readQueue(tx: Tx, p: Principal, type: "verification" | "approvals", today: string, filter: string | null, page: number) {
  const source = type === "verification" ? collectionQueueRows(tx, p, today) : pendingApprovals(tx, p);
  const [result] = await tx<{ counts: Record<string, number>; rows: QueueRow[] }[]>`
    WITH items AS (${source}), totals AS (
      SELECT stage, count(*)::int AS count FROM items GROUP BY stage
    ), page_rows AS (
      SELECT * FROM items WHERE (${filter}::text IS NULL OR stage = ${filter})
       ORDER BY since ASC NULLS LAST, id, stage
       LIMIT ${queuePageSize} OFFSET ${(page - 1) * queuePageSize}
    )
    SELECT coalesce((SELECT jsonb_object_agg(stage, count) FROM totals), '{}'::jsonb) AS counts,
           coalesce((SELECT jsonb_agg(page_rows ORDER BY since ASC NULLS LAST, id, stage) FROM page_rows), '[]'::jsonb) AS rows`;
  return result;
}
