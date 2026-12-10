import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { Table, Td, btnMint } from "@/components/ui";
import { availableMinor, budgetTarget, type Budget } from "@/lib/expenditure";
import { can, type Principal } from "@/lib/rbac/authz";
import { minorToMoney } from "@/lib/settings/guards";
import { approveBudget } from "./actions";

export function budgetMoney(amount: string | bigint) {
  const value = BigInt(amount);
  return value < 0n ? `-${minorToMoney(-value)}` : minorToMoney(value);
}

export function budgetLabel(b: Budget) {
  return [b.entity, b.period, b.fund, b.account].join(" · ");
}

export function BudgetTable({ rows, principal, finance = false }: {
  rows: Budget[]; principal: Principal; finance?: boolean;
}) {
  return (
    <Table head={["Budget", "Owner", "Limit", "Posted expenses", "Reserved", "Available", "Status"]}
      empty="No expense budgets are available in your scope.">
      {rows.map((b) => (
        <tr key={b.id} id={`budget-${b.id}`}>
          <Td>
            {!finance && can(principal, "finance.budget.view", budgetTarget(b))
              ? <Link className="font-bold underline" href={`/finance/budgets?fe=${b.financial_entity_id}#budget-${b.id}`}>{b.fund}</Link>
              : <strong>{b.fund}</strong>}
            <div>{b.entity} · {b.period}</div>
            {can(principal, "accounting.journal.view", budgetTarget(b))
              ? <Link className="underline" href={`/accounting/chart-of-accounts/${b.account_id}`}>{b.account}</Link>
              : <span>{b.account}</span>}
          </Td>
          <Td>{b.owner}{b.approver && <div className="text-xs">Approved by {b.approver}</div>}</Td>
          <Td>{budgetMoney(b.limit_minor)}</Td>
          <Td>
            {budgetMoney(b.actual_minor)}
            {BigInt(b.unallocated_minor) !== 0n && <div className="text-xs">Includes {budgetMoney(b.unallocated_minor)} without a fund</div>}
          </Td>
          <Td>{budgetMoney(b.reserved_minor)}</Td>
          <Td>{b.approver ? budgetMoney(availableMinor(b)) : "—"}</Td>
          <Td>
            {b.period_status === "closed" ? "Period closed" : b.approver ? "Approved" : "Draft"}
            {finance && !b.approver && b.period_status === "open" && b.account_active &&
              b.owner_id !== principal.userId && can(principal, "finance.budget.approve", budgetTarget(b)) &&
              <ActionForm action={approveBudget} submitLabel="Approve budget" submitClassName={btnMint}>
                <input type="hidden" name="budgetId" value={b.id} />
              </ActionForm>}
          </Td>
        </tr>
      ))}
    </Table>
  );
}
