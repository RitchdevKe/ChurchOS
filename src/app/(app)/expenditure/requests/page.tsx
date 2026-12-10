import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { FeaturePage } from "@/components/FeaturePage";
import { Card, Field, NoAccess, Table, Td, btnDanger, fmtDate } from "@/components/ui";
import { Select } from "@/app/(app)/fleet/_sections/fields";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { availableMinor, budgets, budgetTarget } from "@/lib/expenditure";
import { can } from "@/lib/rbac/authz";
import { submitRequest, withdrawRequest } from "../actions";
import { budgetLabel, budgetMoney, BudgetTable } from "../BudgetTable";

const view = "expenditure.request.view";
const create = "expenditure.request.create";
type Request = { id: string; budget_id: string; owner_id: string; owner: string; purpose: string;
  amount_minor: string; submitted_on: string; withdrawn_at: string | null };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const [ctx, { tab }] = await Promise.all([requireContext(), searchParams]);
  const p = ctx.principal;
  if (!can(p, view)) return <NoAccess />;
  const checks = tab === "budget-checks";
  const { rows, requests } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const rows = (await budgets(tx)).filter((b) => can(p, view, budgetTarget(b)));
    const requests = checks || !rows.length ? [] : await tx<Request[]>`
      SELECT r.id, r.budget_id, r.owner_id, u.display_name AS owner, r.purpose, r.amount_minor::text,
             (r.submitted_at AT TIME ZONE ${ctx.tenant.timezone})::date::text AS submitted_on, r.withdrawn_at
        FROM expense_requests r JOIN users u ON u.id = r.owner_id
       WHERE r.budget_id = ANY(${rows.map((b) => b.id)}::uuid[])
       ORDER BY r.submitted_at DESC, r.id`;
    return { rows, requests };
  });
  const byId = new Map(rows.map((b) => [b.id, b]));
  const choices = rows.filter((b) => b.approver && b.period_status === "open" && b.account_active &&
    availableMinor(b) > 0n && can(p, create, budgetTarget(b)));
  return <FeaturePage moduleSlug="expenditure" subSlug="requests" tab={tab} sections={{
    requests: () => (
      <div className="space-y-5">
        {can(p, create) && <Card title="New expense request">
          {choices.length ? <ActionForm action={submitRequest} submitLabel="Submit expense request" className="grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="requestId" value={randomUUID()} />
            <Select label="Budget line" name="budgetId" required placeholder="Choose a budget line" className="sm:col-span-2"
              options={choices.map((b) => ({ value: b.id, label: `${budgetLabel(b)} · ${budgetMoney(availableMinor(b))} available` }))} />
            <Field label="Purpose" name="purpose" minLength={3} maxLength={300} required />
            <Field label="Amount (KES)" name="amount" inputMode="decimal" required />
          </ActionForm> : <p>No approved budget lines have funds available for a new request in your scope.</p>}
        </Card>}
        <Card title="Expense requests">
          <Table head={["Purpose", "Budget line", "Owner", "Submitted", "Amount", "Status"]} empty="There are no expense requests in your scope.">
            {requests.map((r) => {
              const b = byId.get(r.budget_id)!;
              return <tr key={r.id} id={`request-${r.id}`}>
                <Td><strong>{r.purpose}</strong></Td>
                <Td><Link className="underline" href={`?tab=budget-checks#budget-${b.id}`}>{budgetLabel(b)}</Link></Td>
                <Td>{r.owner}</Td>
                <Td>{fmtDate(r.submitted_on)}</Td>
                <Td>{budgetMoney(r.amount_minor)}</Td>
                <Td>
                  {r.withdrawn_at ? "Withdrawn" : "Funds reserved"}
                  {!r.withdrawn_at && r.owner_id === p.userId && can(p, create, budgetTarget(b)) &&
                    <ActionForm action={withdrawRequest} submitLabel="Withdraw" submitClassName={btnDanger}>
                      <input type="hidden" name="requestId" value={r.id} />
                    </ActionForm>}
                </Td>
              </tr>;
            })}
          </Table>
        </Card>
      </div>
    ),
    "budget-checks": () => <Card title="Budget checks">
      <p className="mb-4 text-sm">Available funds are the approved limit less posted expenses and open request reservations.</p>
      <BudgetTable rows={rows.filter((b) => b.approver)} principal={p} />
    </Card>,
  }} />;
}
