import type { Tx } from "@/lib/db";
import { entityFilter, scopeFor, type Principal } from "@/lib/rbac/authz";
import { canSignOff, tripDecision } from "@/lib/fleet/booking";
import { listTrips } from "@/lib/fleet/ops-queries";
import { ALLOWANCE_KINDS, clergyApprovals } from "@/lib/clergy/clergy";
import { financeApprovals } from "@/lib/finance/invoices";
import { BANK_PATH, statementActions, statements } from "@/lib/accounting/bank";
import { listService, serviceActions } from "@/lib/requests/service";

export type Approval = { id: string; kind: string; title: string; detail: string; who: string | null; since: string; amount: string | null; href: string };

/**
 * Everything this person can decide now, oldest first. Unlike the dashboard queue, which lists what
 * is pending in view, this leaves out their own requests and anything their role cannot decide.
 */
export async function myApprovals(tx: Tx, p: Principal): Promise<Approval[]> {
  const trips = (await listTrips(tx, p, { status: ["requested", "hod_approved"], limit: 500 })).flatMap((t): Approval[] => {
    const stage = tripDecision(p, t);
    return stage ? [{ id: t.id, kind: stage === "hod" ? "Vehicle · first approval" : "Vehicle · final approval", title: `${t.destination}`,
      detail: `${t.registration_no} · ${t.requesting_unit} · ${t.number}`, who: t.requested_by_name,
      since: new Date(t.requested_at).toISOString(), amount: null, href: `/fleet/trips/${t.id}` }] : [];
  });
  const workbook = (await listTrips(tx, p, { unsigned: true, limit: 500 })).filter((t) => canSignOff(p, t)).map((t): Approval => ({
    id: t.id, kind: "Workbook · sign-off", title: `${t.registration_no} back from ${t.destination}`, detail: `${t.requesting_unit} · ${t.number}`,
    who: t.driver, since: new Date(t.ended_at!).toISOString(), amount: null, href: `/fleet/trips/${t.id}` }));
  const services = (await listService(tx, p, { desk: true, open: true, limit: 500 })).flatMap((r): Approval[] => {
    const a = serviceActions(p, r);
    const kind = a.decide ? "Service request · decide" : a.start || a.appraise ? "Service request · with you" : a.assign && r.status === "received" ? "Service request · assign" : null;
    return kind ? [{ id: r.id, kind, title: r.subject, detail: `${r.department} · ${r.number}`, who: r.requester,
      since: new Date(r.requested_at).toISOString(), amount: null, href: `/requests/service/${r.id}` }] : [];
  });
  const c = await clergyApprovals(tx, p);
  const clergy = [
    ...c.allowances.map((a): Approval => ({ id: a.id, kind: "Monthly allowance", title: a.person, detail: ALLOWANCE_KINDS[a.kind], who: a.who, since: a.since, amount: a.amount, href: `/welfare/clergy/${a.person_id}` })),
    ...c.deaths.map((d): Approval => ({ id: d.id, kind: "Death reported · confirm", title: d.person, detail: "Closes their login, appointments and allowances", who: d.who, since: d.since, amount: null, href: `/welfare/clergy/${d.person_id}` })),
  ];
  const bank = (await statements(tx, p, { status: "submitted", limit: 200 })).filter((s) => statementActions(p, s).decide).map((s): Approval => ({
    id: s.id, kind: "Bank statement · sign-off", title: s.account, detail: `${s.entity} · to ${s.to_date.split("-").reverse().join("/")}`, who: s.submitter,
    since: new Date(s.submitted_at!).toISOString(), amount: null, href: `${BANK_PATH}/${s.id}` }));
  const welfare = scopeFor(p, "welfare.expense.approve");
  const journals = entityFilter(p, "accounting.journal.approve");
  const budgets = entityFilter(p, "finance.budget.approve");
  const rest = await tx<Approval[]>`
    SELECT w.id, 'Welfare expense' AS kind, w.description AS title, w.number || ' · ' || o.name AS detail, u.display_name AS who,
           w.requested_at::text AS since, w.amount_kes_minor::text AS amount, '/welfare/expenses/' || w.id AS href
      FROM welfare_expenses w JOIN org_units o ON o.id = w.org_unit_id LEFT JOIN users u ON u.id = w.requested_by
     WHERE w.status = 'requested' AND w.requested_by <> ${p.userId}
       AND (${welfare === "all"} OR w.org_unit_id = ANY(${welfare === "all" ? [] : [...welfare]}::uuid[]))
    UNION ALL
    SELECT j.id, 'Journal', j.memo, e.name, u.display_name, coalesce(j.submitted_at, j.created_at)::text, NULL, '/accounting/journals/' || j.id
      FROM journals j JOIN financial_entities e ON e.id = j.financial_entity_id LEFT JOIN users u ON u.id = j.created_by
     WHERE j.status = 'submitted' AND j.created_by <> ${p.userId}
       AND (${journals.all} OR e.reporting_org_unit_id = ANY(${journals.units}::uuid[]) OR e.id = ANY(${journals.entities}::uuid[]))
    UNION ALL
    SELECT b.id, 'Budget', a.code || ' ' || a.name, e.name, u.display_name, b.created_at::text, b.limit_minor::text,
           '/finance/budgets?fe=' || b.financial_entity_id || '#budget-' || b.id
      FROM expense_budgets b JOIN financial_entities e ON e.id = b.financial_entity_id JOIN ledger_accounts a ON a.id = b.account_id
      LEFT JOIN users u ON u.id = b.owner_id
     WHERE b.approved_by IS NULL AND b.owner_id <> ${p.userId}
       AND (${budgets.all} OR e.reporting_org_unit_id = ANY(${budgets.units}::uuid[]) OR e.id = ANY(${budgets.entities}::uuid[]))`;
  return [...trips, ...workbook, ...services, ...clergy, ...bank, ...(await financeApprovals(tx, p)), ...rest].sort((a, b) => new Date(a.since).getTime() - new Date(b.since).getTime());
}
