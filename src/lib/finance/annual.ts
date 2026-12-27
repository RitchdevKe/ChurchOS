import type { Tx } from "@/lib/db";

export type AnnualRow = {
  id: string; fiscal_year: number; fund: string; account: string; account_id: string; account_type: "income" | "expense"; full_year_minor: string; total_minor: string; status: string;
  owner_id: string; owner: string; approver: string | null; months: { period: string; start: string; budget: string; actual: string }[];
};

/** Yearly budgets of one set of books with each month's plan beside what was posted. */
export async function annualBudgets(tx: Tx, entityId: string, year: number) {
  return tx<AnnualRow[]>`
    SELECT b.id, b.fiscal_year, f.name AS fund, a.code || ' ' || a.name AS account, b.account_id, a.account_type, b.full_year_minor::text, b.total_minor::text, b.status, b.owner_id,
           u.display_name AS owner, v.display_name AS approver,
           (SELECT json_agg(json_build_object('period', p.name, 'start', p.start_date, 'budget', coalesce(m.amount_minor, 0)::text, 'actual', coalesce(x.n, 0)::text) ORDER BY p.start_date)
              FROM accounting_periods p LEFT JOIN annual_budget_months m ON m.period_id = p.id AND m.annual_budget_id = b.id
              LEFT JOIN LATERAL (
                SELECT sum(CASE a.account_type WHEN 'income' THEN l.credit_minor - l.debit_minor ELSE l.debit_minor - l.credit_minor END) AS n
                  FROM journal_lines l JOIN journals j ON j.id = l.journal_id AND j.status = 'posted' AND j.period_id = p.id
                 WHERE l.account_id = b.account_id AND (l.fund_id = b.fund_id OR (l.fund_id IS NULL AND f.code = 'GEN' AND f.restriction = 'unrestricted'))) x ON true
             WHERE p.financial_entity_id = b.financial_entity_id AND p.fiscal_year = b.fiscal_year) AS months
      FROM annual_budgets b JOIN funds f ON f.id = b.fund_id JOIN ledger_accounts a ON a.id = b.account_id JOIN users u ON u.id = b.owner_id LEFT JOIN users v ON v.id = b.approved_by
     WHERE b.financial_entity_id = ${entityId} AND b.fiscal_year = ${year} AND b.status <> 'withdrawn' ORDER BY a.account_type DESC, a.code, f.name`;
}

/** Budget and actual for the months that have started. */
export function toDate(r: AnnualRow, today: string) {
  const past = r.months.filter((m) => m.start.slice(0, 10) <= today);
  const budget = past.reduce((a, m) => a + BigInt(m.budget), 0n), actual = past.reduce((a, m) => a + BigInt(m.actual), 0n);
  return { budget, actual, variance: r.account_type === "income" ? actual - budget : budget - actual };
}
