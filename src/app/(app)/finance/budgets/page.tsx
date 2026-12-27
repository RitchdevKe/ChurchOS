import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { FeaturePage } from "@/components/FeaturePage";
import { Card, Field, NoAccess, btnMint } from "@/components/ui";
import { Select } from "@/app/(app)/fleet/_sections/fields";
import { BudgetTable } from "../../expenditure/BudgetTable";
import { AnnualSection } from "../_sections/Annual";
import { createBudget } from "../../expenditure/actions";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { budgets, budgetTarget } from "@/lib/expenditure";
import { can } from "@/lib/rbac/authz";

type Choice = { id: string; name: string };
const view = "finance.budget.view";
const create = "finance.budget.create";
const options = (rows: Choice[]) => rows.map(({ id, name }) => ({ value: id, label: name }));

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; fe?: string; year?: string }> }) {
  const [ctx, { tab, fe, year }] = await Promise.all([requireContext(), searchParams]);
  const p = ctx.principal;
  if (!can(p, view)) return <NoAccess />;
  const { rows, books, selected, fields } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const entities = await tx<(Choice & { reporting_org_unit_id: string | null })[]>`
      SELECT id, name, reporting_org_unit_id FROM financial_entities
       WHERE status = 'active' AND reporting_currency = 'KES' ORDER BY name`;
    const books = entities.filter((e) => can(p, view, budgetTarget({ ...e, financial_entity_id: e.id })));
    const selected = books.find((e) => e.id === fe) ?? books[0];
    const rows = (await budgets(tx)).filter((b) =>
      (!fe || selected?.id === b.financial_entity_id) && can(p, view, budgetTarget(b)));
    if (!selected || !can(p, create, budgetTarget({ ...selected, financial_entity_id: selected.id }))) {
      return { rows, books, selected };
    }
    const periods = await tx<Choice[]>`
      SELECT id, name FROM accounting_periods WHERE financial_entity_id = ${selected.id} AND status = 'open' ORDER BY start_date DESC`;
    const funds = await tx<Choice[]>`
      SELECT id, name FROM funds WHERE financial_entity_id = ${selected.id} AND status = 'active' ORDER BY name`;
    const accounts = await tx<Choice[]>`
      SELECT id, code || ' ' || name AS name FROM ledger_accounts WHERE financial_entity_id = ${selected.id}
        AND account_type = 'expense' AND status = 'active' AND is_postable ORDER BY code`;
    return { rows, books, selected, fields: { periods, funds, accounts } };
  });
  const canPrepare = fields && fields.periods.length > 0 && fields.funds.length > 0 && fields.accounts.length > 0;
  return <FeaturePage moduleSlug="finance" subSlug="budgets" tab={tab} keep={{ fe }} sections={{
    annual: () => <AnnualSection fe={fe} year={year} />,
    variance: () => <div className="space-y-5">
      {books.length > 0 && <Card>
        <form className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="tab" value="variance" />
          <Select label="Financial entity" name="fe" options={options(books)} defaultValue={fe ? selected?.id : ""} placeholder="All books" />
          <button className={btnMint}>Show budgets</button>
        </form>
      </Card>}
      <Card title="Expense budgets" actions={can(p, "expenditure.request.view") &&
        <Link className="text-sm font-bold underline" href="/expenditure/requests?tab=budget-checks">Budget checks</Link>}>
        <BudgetTable rows={rows} principal={p} finance />
      </Card>
      {fields && <Card title={`Prepare a budget line · ${selected?.name}`}>
        {canPrepare ? <ActionForm action={createBudget} submitLabel="Save draft budget" className="grid gap-3 sm:grid-cols-2">
          <Select label="Accounting period" name="periodId" options={options(fields.periods)} required placeholder="Choose a period" />
          <Select label="Fund" name="fundId" options={options(fields.funds)} required placeholder="Choose a fund" />
          <Select label="Expense account" name="accountId" options={options(fields.accounts)} required placeholder="Choose an account" />
          <Field label="Budget limit (KES)" name="amount" inputMode="decimal" required />
        </ActionForm> : <p>These books need an open period, an active fund and an active expense account to prepare a budget line.</p>}
      </Card>}
    </div>,
  }} />;
}
