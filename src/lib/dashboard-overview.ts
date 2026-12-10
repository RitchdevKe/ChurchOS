import type { Tx } from "@/lib/db";
import { entityFilter, scopeFor, type Principal } from "@/lib/rbac/authz";

const dashboard = "dashboard.dashboard.view";
export const collectionView = "finance.collection.view";
export const journalView = "accounting.journal.view";
export const requestView = "expenditure.request.view";
export const confirmed = ["verified", "posted"];
export const collectionQueue = ["submitted", "returned"];

export function overviewDates(today: string) {
  const day = new Date(`${today}T00:00:00Z`);
  const start = new Date(day);
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  return {
    today, week: start.toISOString().slice(0, 10),
    month: `${today.slice(0, 7)}-01`, year: `${today.slice(0, 4)}-01-01`,
  };
}

export const overviewRecordsHref = (view: string, today: string) =>
  `/dashboard/records?view=${view}&asOf=${today}`;

export function collectionScope(p: Principal) {
  const dash = scopeFor(p, dashboard);
  const source = scopeFor(p, collectionView);
  if (dash === "all") return source === "all" ? null : [...source];
  return [...dash].filter((id) => source === "all" || source.has(id));
}

function booksScope(tx: Tx, p: Principal, permission: string, kesOnly = true) {
  const source = entityFilter(p, permission);
  const dash = entityFilter(p, dashboard);
  return tx`
    SELECT e.id FROM financial_entities e WHERE e.status = 'active'
      AND (NOT ${kesOnly} OR e.reporting_currency = 'KES')
      AND (${source.all} OR e.reporting_org_unit_id = ANY(${source.units}::uuid[]) OR e.id = ANY(${source.entities}::uuid[]))
      AND (${dash.all} OR e.reporting_org_unit_id = ANY(${dash.units}::uuid[]) OR e.id = ANY(${dash.entities}::uuid[]))`;
}

export function collectionRecords(tx: Tx, p: Principal, today: string, from: string | null, statuses?: string[]) {
  const ids = collectionScope(p);
  return tx`
    SELECT b.id, coalesce(b.number, b.service) AS label, o.name AS unit, b.org_unit_id, o.kind AS unit_kind,
           b.collection_date AS day, b.status, b.total_minor AS amount, u.display_name AS owner, b.created_at
      FROM collection_batches b JOIN org_units o ON o.id = b.org_unit_id
      LEFT JOIN users u ON u.id = b.created_by
     WHERE (${ids}::uuid[] IS NULL OR b.org_unit_id = ANY(${ids}::uuid[]))
       AND b.collection_date <= ${today}::date AND (${from}::date IS NULL OR b.collection_date >= ${from}::date)
       AND (${statuses ?? null}::text[] IS NULL OR b.status = ANY(${statuses ?? null}::text[]))`;
}

export function categoryRecords(tx: Tx, p: Principal, today: string, from: string) {
  return tx`
    SELECT b.id, b.label, b.unit, b.day, b.owner, c.id AS category_id, c.name AS category,
           sum(l.amount_minor) AS amount
      FROM (${collectionRecords(tx, p, today, from, confirmed)}) b
      JOIN collection_lines l ON l.batch_id = b.id JOIN collection_categories c ON c.id = l.category_id
     GROUP BY b.id, b.label, b.unit, b.day, b.owner, c.id, c.name`;
}

export function expenseJournals(tx: Tx, p: Principal, today: string, from: string) {
  return tx`
    SELECT j.id, j.number AS label, e.name AS unit, j.journal_date AS day, j.memo,
           u.display_name AS owner, sum(l.debit_minor - l.credit_minor) AS amount
      FROM journals j JOIN journal_lines l ON l.journal_id = j.id
      JOIN ledger_accounts a ON a.id = l.account_id
      JOIN financial_entities e ON e.id = j.financial_entity_id LEFT JOIN users u ON u.id = j.created_by
     WHERE j.financial_entity_id IN (${booksScope(tx, p, journalView)})
       AND j.status = 'posted' AND a.account_type = 'expense'
       AND j.journal_date BETWEEN ${from}::date AND ${today}::date
     GROUP BY j.id, e.name, u.display_name`;
}

export function submittedJournals(tx: Tx, p: Principal) {
  return tx`
    SELECT j.id, j.memo AS label, e.name AS unit, j.journal_date AS day, u.display_name AS owner
      FROM journals j JOIN financial_entities e ON e.id = j.financial_entity_id LEFT JOIN users u ON u.id = j.created_by
     WHERE j.financial_entity_id IN (${booksScope(tx, p, journalView, false)}) AND j.status = 'submitted'`;
}

export function openRequests(tx: Tx, p: Principal) {
  return tx`
    SELECT r.id, r.purpose AS label, e.name AS unit, r.submitted_at AS submitted, r.amount_minor AS amount,
           u.display_name AS owner
      FROM expense_requests r JOIN expense_budgets b ON b.id = r.budget_id
      JOIN financial_entities e ON e.id = b.financial_entity_id JOIN users u ON u.id = r.owner_id
     WHERE b.financial_entity_id IN (${booksScope(tx, p, requestView)}) AND r.withdrawn_at IS NULL`;
}

export function outstationSubmissions(tx: Tx, p: Principal, today: string, week: string) {
  const ids = collectionScope(p);
  return tx`
    WITH submissions AS (${collectionRecords(tx, p, today, week, submissionStatuses)})
    SELECT o.id AS unit_id, o.name AS unit, b.id, b.label, b.day, b.status, b.owner
      FROM org_units o LEFT JOIN LATERAL (
        SELECT * FROM submissions b WHERE b.org_unit_id = o.id
        ORDER BY b.day DESC, b.created_at DESC, b.id DESC LIMIT 1
      ) b ON true
     WHERE o.kind = 'outstation' AND o.status = 'active'
       AND (${ids}::uuid[] IS NULL OR o.id = ANY(${ids}::uuid[]))`;
}

export function visibleUnits(tx: Tx, p: Principal) {
  const dash = scopeFor(p, dashboard);
  const source = scopeFor(p, "registration.org_unit.view");
  const ids = dash === "all" ? source === "all" ? null : [...source] : [...dash].filter((id) => source === "all" || source.has(id));
  return tx`SELECT id, name, code, kind FROM org_units
    WHERE status = 'active' AND kind IN ('parish', 'outstation', 'deanery')
      AND (${ids}::uuid[] IS NULL OR id = ANY(${ids}::uuid[]))`;
}

export function visibleFunds(tx: Tx, p: Principal) {
  return tx`SELECT f.id, f.name, f.restriction, e.name AS unit
    FROM funds f JOIN financial_entities e ON e.id = f.financial_entity_id
    WHERE f.status = 'active' AND f.financial_entity_id IN (${booksScope(tx, p, "registration.fund.view", false)})`;
}

export function ownRoles(tx: Tx, userId: string) {
  return tx`
    SELECT ra.id, r.name, ra.scope_type, ou.name AS unit, f.name AS fe
      FROM role_assignments ra JOIN roles r ON r.id = ra.role_id
      LEFT JOIN org_units ou ON ou.id = ra.scope_org_unit_id
      LEFT JOIN financial_entities f ON f.id = ra.scope_financial_entity_id
     WHERE ra.user_id = ${userId} AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())`;
}

export function ownActivity(tx: Tx, userId: string) {
  return tx`SELECT id, occurred_at, action, outcome FROM audit_events
    WHERE actor_user_id = ${userId} ORDER BY id DESC LIMIT 5`;
}

export const submissionStatuses = ["submitted", "returned", "verified", "posted"];

export async function overviewTotals(tx: Tx, p: Principal, today: string) {
  const { month, year, week } = overviewDates(today);
  const [months, categories, [expenses], [requests], [queue], submissions, structure, funds] = await Promise.all([
    tx<{ month: string; amount: string; posted: string }[]>`
      SELECT to_char(day, 'YYYY-MM') AS month, sum(amount)::text AS amount,
             coalesce(sum(amount) FILTER (WHERE status = 'posted'), 0)::text AS posted
        FROM (${collectionRecords(tx, p, today, year, confirmed)}) b GROUP BY 1 ORDER BY 1`,
    tx<{ label: string; amount: string }[]>`
      SELECT category AS label, sum(amount)::text AS amount
        FROM (${categoryRecords(tx, p, today, month)}) c
       GROUP BY category_id, category ORDER BY sum(amount) DESC, category`,
    tx<{ amount: string; count: number }[]>`
      SELECT coalesce(sum(amount), 0)::text AS amount, count(*)::int AS count
        FROM (${expenseJournals(tx, p, today, month)}) j`,
    tx<{ amount: string; count: number }[]>`
      SELECT coalesce(sum(amount), 0)::text AS amount, count(*)::int AS count FROM (${openRequests(tx, p)}) r`,
    tx<{ submitted: number; returned: number; journals: number }[]>`
      SELECT count(*) FILTER (WHERE status = 'submitted')::int AS submitted,
             count(*) FILTER (WHERE status = 'returned')::int AS returned,
             (SELECT count(*)::int FROM (${submittedJournals(tx, p)}) j) AS journals
        FROM (${collectionRecords(tx, p, today, null, collectionQueue)}) b`,
    tx<{ unit_id: string; unit: string; id: string | null; status: string | null }[]>`
      SELECT * FROM (${outstationSubmissions(tx, p, today, week)}) s ORDER BY unit, unit_id LIMIT 8`,
    tx<{ kind: string; count: number }[]>`
      SELECT kind, count(*)::int AS count FROM (${visibleUnits(tx, p)}) o GROUP BY kind`,
    tx<{ restriction: string; count: number }[]>`
      SELECT restriction, count(*)::int AS count FROM (${visibleFunds(tx, p)}) f GROUP BY restriction`,
  ]);
  return { months, categories, expenses, requests, queue, submissions, structure, funds };
}
