"use server";

import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { ForbiddenError } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { canOnEntity } from "@/lib/accounting/queries";
import { kes } from "@/lib/fleet/catalog";
import { booksOf } from "@/lib/finance/invoices";
import { spreadYear } from "@/lib/finance/calc";
import { nearestHolders, notify, resolveNotices } from "@/lib/notifications";
import { emailNotices } from "@/lib/notification-mail";
import type { ActionResult } from "@/components/ActionForm";

const PATHS = ["/finance/budgets", "/expenditure/requests", "/approvals", "/home"];
const CREATE = "finance.budget.create", APPROVE = "finance.budget.approve";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function createAnnualBudget(entityId: string, year: number, _: ActionResult, form: FormData): Promise<ActionResult> {
  return settingsAction(CREATE, PATHS, async (ctx, tx) => {
    const e = UUID.test(entityId) ? await booksOf(tx, entityId) : null;
    if (!e || !Number.isInteger(year)) throw new UserError("Choose the books and the year.");
    if (!canOnEntity(ctx.principal, CREATE, e)) throw new ForbiddenError(CREATE);
    const accountId = String(form.get("accountId") ?? ""), fundId = String(form.get("fundId") ?? ""), start = String(form.get("startId") ?? "");
    let full: bigint | null;
    try { full = parseMoneyToMinor(String(form.get("amount") ?? "")); } catch (x) { throw new UserError((x as Error).message); }
    if (!full) throw new UserError("Enter the amount for the year.");
    const [account] = UUID.test(accountId) ? await tx<{ account_type: string }[]>`SELECT account_type FROM ledger_accounts WHERE id = ${accountId} AND financial_entity_id = ${e.id} AND status = 'active' AND is_postable` : [];
    if (!account || !["income", "expense"].includes(account.account_type)) throw new UserError("Choose an income or expense account.");
    const [fund] = UUID.test(fundId) ? await tx`SELECT 1 FROM funds WHERE id = ${fundId} AND financial_entity_id = ${e.id} AND status = 'active'` : [];
    if (!fund) throw new UserError("Choose a fund of these books.");
    const periods = await tx<{ id: string }[]>`SELECT id FROM accounting_periods WHERE financial_entity_id = ${e.id} AND fiscal_year = ${year} ORDER BY start_date`;
    const skip = periods.findIndex((p) => p.id === start);
    if (skip < 0) throw new UserError("Choose the first month.");
    const { total, amounts } = spreadYear(full, periods.length, skip, form.get("reduce") === "on");
    if (amounts.some((a) => a <= 0n)) throw new UserError("The amount is too small to spread over the months.");
    const [dup] = await tx`SELECT 1 FROM annual_budgets WHERE financial_entity_id = ${e.id} AND fiscal_year = ${year} AND fund_id = ${fundId} AND account_id = ${accountId} AND status <> 'withdrawn'`;
    if (dup) throw new UserError("That account and fund already have a budget for the year.");
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO annual_budgets (tenant_id, financial_entity_id, fiscal_year, fund_id, account_id, full_year_minor, total_minor, owner_id)
      VALUES (app_tenant_id(), ${e.id}, ${year}, ${fundId}, ${accountId}, ${full.toString()}, ${total.toString()}, ${ctx.user.id}) RETURNING id`;
    for (const [i, a] of amounts.entries()) await tx`INSERT INTO annual_budget_months (tenant_id, financial_entity_id, annual_budget_id, period_id, amount_minor)
      VALUES (app_tenant_id(), ${e.id}, ${row.id}, ${periods[skip + i].id}, ${a.toString()})`;
    await audit(tx, { action: CREATE, entityType: "annual_budgets", entityId: row.id, actorUserId: ctx.user.id, details: { fiscal_year: year, full_year_minor: full.toString(), total_minor: total.toString(), months: amounts.length } });
    if (e.reporting_org_unit_id) emailNotices(ctx.tenant.id, await notify(tx, await nearestHolders(tx, APPROVE, e.reporting_org_unit_id, [ctx.user.id], e.id),
      { title: "A yearly budget needs your approval", href: `/finance/budgets?tab=annual&fe=${e.id}&year=${year}`, entityType: "annual_budgets", entityId: row.id, needsAction: true }));
    return `${kes(total)} spread over ${amounts.length} months and sent for approval.`;
  });
}

async function draft(tx: Parameters<Parameters<typeof settingsAction>[2]>[1], id: string) {
  const [b] = UUID.test(id) ? await tx<{ id: string; owner_id: string; status: string; financial_entity_id: string; account_type: string; fund_id: string; account_id: string }[]>`
    SELECT b.id, b.owner_id, b.status, b.financial_entity_id, a.account_type, b.fund_id, b.account_id FROM annual_budgets b JOIN ledger_accounts a ON a.id = b.account_id WHERE b.id = ${id} FOR UPDATE OF b` : [];
  if (!b) throw new UserError("That budget does not exist.");
  if (b.status !== "draft") throw new UserError("That budget has already been decided.");
  return b;
}

/** Approve the year. Expense budgets also become the monthly limits that spending requests are checked against. */
export async function approveAnnualBudget(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return settingsAction(APPROVE, PATHS, async (ctx, tx) => {
    const b = await draft(tx, id), e = await booksOf(tx, b.financial_entity_id);
    if (!e || !canOnEntity(ctx.principal, APPROVE, e)) throw new ForbiddenError(APPROVE);
    if (b.owner_id === ctx.user.id) throw new UserError("You prepared this budget, so another person must approve it.");
    if (b.account_type === "expense") {
      const [clash] = await tx<{ name: string }[]>`
        SELECT p.name FROM annual_budget_months m JOIN accounting_periods p ON p.id = m.period_id JOIN expense_budgets x ON x.period_id = m.period_id AND x.fund_id = ${b.fund_id} AND x.account_id = ${b.account_id}
         WHERE m.annual_budget_id = ${id} ORDER BY p.start_date LIMIT 1`;
      if (clash) throw new UserError(`${clash.name} already has its own monthly budget for this account and fund. Withdraw this one and start it from a later month.`);
      await tx`INSERT INTO expense_budgets (tenant_id, financial_entity_id, period_id, fund_id, account_id, limit_minor, owner_id, approved_by, approved_at)
               SELECT app_tenant_id(), financial_entity_id, period_id, ${b.fund_id}, ${b.account_id}, amount_minor, ${b.owner_id}, ${ctx.user.id}, now() FROM annual_budget_months WHERE annual_budget_id = ${id}`;
    }
    await tx`UPDATE annual_budgets SET status = 'approved', approved_by = ${ctx.user.id}, approved_at = now() WHERE id = ${id}`;
    await audit(tx, { action: APPROVE, entityType: "annual_budgets", entityId: id, actorUserId: ctx.user.id });
    await resolveNotices(tx, "annual_budgets", id);
    return b.account_type === "expense" ? "Approved. Each month's limit is now in force." : "Approved.";
  });
}

export async function withdrawAnnualBudget(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return settingsAction("finance.budget.view", PATHS, async (ctx, tx) => {
    const b = await draft(tx, id), e = await booksOf(tx, b.financial_entity_id);
    if (!e || (b.owner_id !== ctx.user.id && !canOnEntity(ctx.principal, APPROVE, e))) throw new ForbiddenError(APPROVE);
    await tx`UPDATE annual_budgets SET status = 'withdrawn' WHERE id = ${id}`;
    await audit(tx, { action: "finance.budget.withdraw", entityType: "annual_budgets", entityId: id, actorUserId: ctx.user.id });
    await resolveNotices(tx, "annual_budgets", id);
    return "Withdrawn.";
  });
}
