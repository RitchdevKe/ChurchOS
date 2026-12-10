"use server";

import { z } from "zod";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { budgetTarget, lockBudget, submitExpenseRequest, withdrawExpenseRequest } from "@/lib/expenditure";
import { assertCan, assertNotMaker } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { settingsAction } from "@/lib/settings/run";
import type { ActionResult } from "@/components/ActionForm";

const paths = ["/expenditure/requests", "/finance/budgets"];
const requestPermission = "expenditure.request.create";
const budgetCreate = "finance.budget.create";
const budgetApprove = "finance.budget.approve";

function uuid(form: FormData, name: string, error: string) {
  const result = z.string().uuid().safeParse(form.get(name));
  if (!result.success) throw new UserError(error);
  return result.data;
}

function amount(form: FormData) {
  const amount = parseMoneyToMinor(String(form.get("amount") ?? ""));
  if (amount === null || amount <= 0n) throw new UserError("Enter a positive amount in KES.");
  return amount;
}

export async function submitRequest(_: ActionResult, form: FormData) {
  return settingsAction(requestPermission, paths, async (ctx, tx) => {
    const purpose = String(form.get("purpose") ?? "").trim();
    if (purpose.length < 3 || purpose.length > 300) throw new UserError("Enter a purpose between 3 and 300 characters.");
    await submitExpenseRequest(tx, ctx.principal, {
      id: uuid(form, "requestId", "Refresh the page to start a new request."),
      budgetId: uuid(form, "budgetId", "Choose an expense budget."),
      purpose, amount: amount(form),
    });
    return "Expense request submitted and funds reserved.";
  });
}

export async function withdrawRequest(_: ActionResult, form: FormData) {
  return settingsAction(requestPermission, paths, async (ctx, tx) => {
    await withdrawExpenseRequest(tx, ctx.principal, uuid(form, "requestId", "Choose an expense request."));
    return "Expense request withdrawn and funds released.";
  });
}

export async function createBudget(_: ActionResult, form: FormData) {
  return settingsAction(budgetCreate, paths, async (ctx, tx) => {
    const period = uuid(form, "periodId", "Choose an open accounting period.");
    const fund = uuid(form, "fundId", "Choose a fund.");
    const account = uuid(form, "accountId", "Choose an expense account.");
    const limit = amount(form);
    const [target] = await tx<{ financial_entity_id: string; reporting_org_unit_id: string | null }[]>`
      SELECT e.id AS financial_entity_id, e.reporting_org_unit_id
        FROM accounting_periods p JOIN financial_entities e ON e.id = p.financial_entity_id
        JOIN funds f ON f.financial_entity_id = e.id AND f.id = ${fund}
        JOIN ledger_accounts a ON a.financial_entity_id = e.id AND a.id = ${account}
       WHERE p.id = ${period} AND p.status = 'open' AND f.status = 'active'
         AND e.status = 'active' AND e.reporting_currency = 'KES'
         AND a.account_type = 'expense' AND a.status = 'active' AND a.is_postable
       FOR SHARE OF p, a, f`;
    if (!target) throw new UserError("Choose an open period, a fund and an active expense account from the same books.");
    assertCan(ctx.principal, budgetCreate, budgetTarget(target));
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO expense_budgets (tenant_id, financial_entity_id, period_id, fund_id, account_id, limit_minor, owner_id)
      VALUES (app_tenant_id(), ${target.financial_entity_id}, ${period}, ${fund}, ${account}, ${limit}, ${ctx.user.id})
      ON CONFLICT (tenant_id, financial_entity_id, period_id, fund_id, account_id) DO NOTHING RETURNING id`;
    if (!row) throw new UserError("A budget already exists for that period, fund and expense account.");
    await audit(tx, { action: "finance.budget.create", entityType: "expense_budget", entityId: row.id,
      actorUserId: ctx.user.id });
    return "Draft budget saved for approval.";
  });
}

export async function approveBudget(_: ActionResult, form: FormData) {
  return settingsAction(budgetApprove, paths, async (ctx, tx) => {
    const b = await lockBudget(tx, uuid(form, "budgetId", "Choose a budget."));
    assertCan(ctx.principal, budgetApprove, budgetTarget(b));
    assertNotMaker(ctx.principal, b.owner_id);
    if (b.approver) return "Budget already approved.";
    if (b.period_status !== "open" || !b.account_active) {
      throw new UserError("The budget needs an active expense account and an open accounting period.");
    }
    await tx`UPDATE expense_budgets SET approved_by = ${ctx.user.id}, approved_at = now() WHERE id = ${b.id}`;
    await audit(tx, { action: "finance.budget.approve", entityType: "expense_budget", entityId: b.id,
      actorUserId: ctx.user.id });
    return "Budget approved for expense requests.";
  });
}
