import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import type { Tx } from "@/lib/db";
import { assertCan, type Principal } from "@/lib/rbac/authz";

export type Budget = {
  id: string;
  financial_entity_id: string;
  reporting_org_unit_id: string | null;
  entity: string;
  period: string;
  period_status: string;
  fund: string;
  fund_id: string;
  account_id: string;
  account: string;
  account_active: boolean;
  owner: string;
  owner_id: string;
  approver: string | null;
  limit_minor: string;
  actual_minor: string;
  unallocated_minor: string;
  reserved_minor: string;
};

export const budgetTarget = (b: Pick<Budget, "financial_entity_id" | "reporting_org_unit_id">) => ({
  orgUnitId: b.reporting_org_unit_id, financialEntityId: b.financial_entity_id,
});

export const availableMinor = (b: Budget) =>
  BigInt(b.limit_minor) - BigInt(b.actual_minor) - BigInt(b.reserved_minor);

export function budgets(tx: Tx, id?: string) {
  return tx<Budget[]>`
    SELECT b.id, b.financial_entity_id, e.reporting_org_unit_id, e.name AS entity, p.name AS period,
           p.status AS period_status, f.name AS fund, b.fund_id, a.id AS account_id, a.code || ' ' || a.name AS account,
           (a.status = 'active' AND a.account_type = 'expense' AND a.is_postable AND f.status = 'active'
             AND e.status = 'active' AND e.reporting_currency = 'KES') AS account_active,
           u.display_name AS owner, b.owner_id, reviewer.display_name AS approver,
           b.limit_minor::text, coalesce(actual.total, 0)::text AS actual_minor,
           coalesce(actual.unallocated, 0)::text AS unallocated_minor,
           coalesce(reservations.total, 0)::text AS reserved_minor
      FROM expense_budgets b
      JOIN financial_entities e ON e.id = b.financial_entity_id
      JOIN accounting_periods p ON p.id = b.period_id
      JOIN funds f ON f.id = b.fund_id
      JOIN ledger_accounts a ON a.id = b.account_id
      JOIN users u ON u.id = b.owner_id
      LEFT JOIN users reviewer ON reviewer.id = b.approved_by
      LEFT JOIN LATERAL (
        SELECT sum(l.debit_minor - l.credit_minor) AS total,
               sum(l.debit_minor - l.credit_minor) FILTER (WHERE l.fund_id IS NULL) AS unallocated
          FROM journal_lines l JOIN journals j ON j.id = l.journal_id
         WHERE l.account_id = b.account_id
           AND (l.fund_id = b.fund_id OR (l.fund_id IS NULL AND f.code = 'GEN' AND f.restriction = 'unrestricted'))
           AND j.period_id = b.period_id AND j.status = 'posted'
      ) actual ON true
      LEFT JOIN LATERAL (
        SELECT sum(r.amount_minor) AS total FROM expense_requests r
         WHERE r.budget_id = b.id AND r.tenant_id = b.tenant_id AND r.withdrawn_at IS NULL
           -- Once its bill is approved the cost is a posted expense, so it is no longer held as well.
           AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.expense_request_id = r.id AND i.status = 'approved')
      ) reservations ON true
     WHERE (${id ?? null}::uuid IS NULL OR b.id = ${id ?? null}::uuid)
     ORDER BY p.start_date DESC, e.name, f.name, a.code`;
}

export async function lockBudget(tx: Tx, id: string) {
  const [key] = await tx<{ period_id: string; account_id: string; fund_id: string }[]>`
    SELECT period_id, account_id, fund_id FROM expense_budgets WHERE id = ${id} FOR UPDATE`;
  if (!key) throw new UserError("Choose an existing expense budget.");
  await tx`SELECT id FROM accounting_periods WHERE id = ${key.period_id} FOR SHARE`;
  await tx`SELECT id FROM ledger_accounts WHERE id = ${key.account_id} FOR SHARE`;
  await tx`SELECT id FROM funds WHERE id = ${key.fund_id} FOR SHARE`;
  const [budget] = await budgets(tx, id);
  return budget;
}

export async function submitExpenseRequest(tx: Tx, principal: Principal, input: {
  id: string; budgetId: string; purpose: string; amount: bigint;
}) {
  const b = await lockBudget(tx, input.budgetId);
  assertCan(principal, "expenditure.request.create", budgetTarget(b));
  if (input.amount <= 0n) throw new UserError("Enter a positive amount in KES.");
  const [prior] = await tx<{ owner_id: string; budget_id: string; purpose: string; amount_minor: string }[]>`
    SELECT owner_id, budget_id, purpose, amount_minor::text FROM expense_requests WHERE id = ${input.id}`;
  if (prior) {
    if (prior.owner_id === principal.userId && prior.budget_id === b.id &&
        prior.purpose === input.purpose && BigInt(prior.amount_minor) === input.amount) return;
    throw new UserError("This form has already been submitted. Refresh before making a new request.");
  }
  if (!b.approver || b.period_status !== "open" || !b.account_active) {
    throw new UserError("Choose an approved budget on an active expense account in an open accounting period.");
  }
  if (input.amount > availableMinor(b)) {
    throw new UserError("The request exceeds the available budget. Review budget checks for the remaining amount.");
  }
  await tx`INSERT INTO expense_requests (id, tenant_id, budget_id, owner_id, purpose, amount_minor)
           VALUES (${input.id}, app_tenant_id(), ${b.id}, ${principal.userId}, ${input.purpose}, ${input.amount})`;
  await audit(tx, { action: "expenditure.request.submit", entityType: "expense_request", entityId: input.id,
    actorUserId: principal.userId, details: { budgetId: b.id, amountMinor: input.amount.toString() } });
}

export async function withdrawExpenseRequest(tx: Tx, principal: Principal, id: string) {
  const [r] = await tx<{ owner_id: string; budget_id: string }[]>`
    SELECT owner_id, budget_id FROM expense_requests WHERE id = ${id}`;
  if (!r || r.owner_id !== principal.userId) throw new UserError("Choose one of your own expense requests.");
  const b = await lockBudget(tx, r.budget_id);
  assertCan(principal, "expenditure.request.create", budgetTarget(b));
  const updated = await tx`UPDATE expense_requests SET withdrawn_at = now()
    WHERE id = ${id} AND withdrawn_at IS NULL RETURNING id`;
  if (updated.length) {
    await audit(tx, { action: "expenditure.request.withdraw", entityType: "expense_request", entityId: id,
      actorUserId: principal.userId });
  }
}
