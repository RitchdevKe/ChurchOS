import Link from "next/link";
import { annualBudgets, toDate, type AnnualRow } from "@/lib/finance/annual";
import { fundsAndUnits, postableAccounts } from "@/lib/accounting/queries";
import { kes } from "@/lib/fleet/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Table, Td, btnGhost, btnPrimary } from "@/components/ui";
import { Select } from "@/app/(app)/fleet/_sections/fields";
import { BooksPicker, NoBooks, booksCtx } from "@/app/(app)/accounting/_sections/common";
import { approveAnnualBudget, createAnnualBudget, withdrawAnnualBudget } from "../annual-actions";

const plain = (v: bigint | string) => { const n = BigInt(v); return `${n < 0n ? "-" : ""}${kes(n < 0n ? -n : n).replace("KES ", "")}`; };

function BudgetCard({ r, today, me, canApprove }: { r: AnnualRow; today: string; me: string; canApprove: boolean }) {
  const d = toDate(r, today), income = r.account_type === "income", bad = d.variance < 0n;
  const pct = d.budget > 0n ? Math.max(0, Math.min(100, Number((d.actual * 100n) / d.budget))) : 0;
  return (
    <li className="rounded-2xl border border-ice-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><h3 className="font-extrabold text-ocean">{r.account}</h3><p className="text-xs text-ink/65">{income ? "Income" : "Expense"}, {r.fund}</p></div>
        <Badge tone={r.status === "approved" ? "mint" : "amber"}>{r.status === "approved" ? "Approved" : "Waiting for approval"}</Badge>
      </div>
      <p className="mt-2 text-sm">Budget <strong className="tabular-nums text-ocean">{kes(r.total_minor)}</strong>{r.full_year_minor !== r.total_minor && <span className="text-ink/65"> (part of {kes(r.full_year_minor)} for a full year)</span>}</p>
      {r.status === "approved" && <>
        <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
          <div><dt className="text-xs text-ink/65">Planned so far</dt><dd className="font-bold tabular-nums">{plain(d.budget)}</dd></div>
          <div><dt className="text-xs text-ink/65">{income ? "Received" : "Spent"}</dt><dd className="font-bold tabular-nums">{plain(d.actual)}</dd></div>
          <div><dt className="text-xs text-ink/65">{income ? (bad ? "Short by" : "Ahead by") : bad ? "Over by" : "Left"}</dt><dd className={`font-black tabular-nums ${bad ? "text-amber-800" : "text-ocean"}`}>{plain(bad ? -d.variance : d.variance)}</dd></div>
        </dl>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-ice-200" role="img" aria-label={`${pct}% of the plan so far`}><div className={`h-full ${bad && !income ? "bg-amber-500" : "bg-mint"}`} style={{ width: `${pct}%` }} /></div>
      </>}
      <details className="mt-2"><summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold text-ocean">Month by month</summary>
        <Table head={["Month", "Budget", income ? "Received" : "Spent"]}>{r.months.map((m) => <tr key={m.period}><Td>{m.period}</Td><Td className="text-right tabular-nums">{plain(m.budget)}</Td><Td className="text-right tabular-nums">{plain(m.actual)}</Td></tr>)}</Table>
      </details>
      <p className="text-xs text-ink/65">Prepared by {r.owner}{r.approver ? `, approved by ${r.approver}` : ""}</p>
      {r.status === "draft" && <div className="mt-3 flex flex-wrap gap-2">
        {canApprove && r.owner_id !== me && <ActionForm action={approveAnnualBudget.bind(null, r.id)} submitLabel="Approve" submitClassName={btnPrimary} />}
        {(canApprove || r.owner_id === me) && <ActionForm action={withdrawAnnualBudget.bind(null, r.id)} submitLabel="Withdraw" submitClassName={btnGhost} confirm="Withdraw this budget?" />}
      </div>}
    </li>
  );
}

export async function AnnualSection({ fe, year }: { fe?: string; year?: string }) {
  const { ctx, run, entities, entity, may, today } = await booksCtx(fe, "finance.budget.view");
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const periods = await run((tx) => tx<{ id: string; name: string; fiscal_year: number; start: string; end: string }[]>`
    SELECT id, name, fiscal_year, start_date::text AS start, end_date::text AS end FROM accounting_periods WHERE financial_entity_id = ${entity.id} ORDER BY start_date`);
  const years = [...new Set(periods.map((p) => p.fiscal_year))];
  const now = periods.find((p) => p.start <= today && p.end >= today)?.fiscal_year ?? years.at(-1);
  const y = years.includes(Number(year)) ? Number(year) : now;
  const base = "/finance/budgets", head = <><BooksPicker entities={entities} current={entity} base={base} tab="annual" extra={year ? `&year=${year}` : ""} />
    <SectionIntro text="Plan income and spending for the year. The amount is spread evenly over the months; once approved, expense budgets also become the monthly limits for spending requests." /></>;
  if (!y) return <div className="space-y-5">{head}<Card><p className="text-sm text-ink/70">{entity.name} has no financial year yet. The accountant opens one under Accounts &gt; Close &amp; statements.</p></Card></div>;
  const months = periods.filter((p) => p.fiscal_year === y);
  const canCreate = may("finance.budget.create");
  const d = await run(async (tx) => ({ rows: await annualBudgets(tx, entity.id, y),
    accounts: canCreate ? (await postableAccounts(tx, entity.id)).filter((a) => a.account_type === "income" || a.account_type === "expense") : [], funds: canCreate ? (await fundsAndUnits(tx, entity.id)).funds : [] }));
  return (
    <div className="space-y-5">
      {head}
      {years.length > 1 && <nav aria-label="Year" className="flex flex-wrap gap-1.5">{years.map((x) => <Link key={x} href={`${base}?tab=annual&fe=${entity.id}&year=${x}`} aria-current={x === y ? "true" : undefined}
        className={`flex min-h-11 items-center rounded-full border-2 px-4 text-sm font-bold sm:min-h-8 ${x === y ? "border-ocean bg-ocean text-white" : "border-ocean/20 bg-white text-ocean"}`}>{x}</Link>)}</nav>}
      {d.rows.length ? <ul className="grid items-start gap-3 lg:grid-cols-2">{d.rows.map((r) => <BudgetCard key={r.id} r={r} today={today} me={ctx.user.id} canApprove={may("finance.budget.approve")} />)}</ul>
        : <Card><p className="text-sm text-ink/70">No budgets for {y} yet.</p></Card>}
      {canCreate && <Card title={`Add a budget for ${y}`}>
        {d.accounts.length && d.funds.length ? <ActionForm action={createAnnualBudget.bind(null, entity.id, y)} submitLabel="Send for approval" className="grid gap-3 sm:grid-cols-2">
          <Select label="Account" name="accountId" required placeholder="Choose..." options={d.accounts.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))} />
          <Select label="Fund" name="fundId" required options={d.funds.map((f) => ({ value: f.id, label: f.name }))} defaultValue={d.funds.find((f) => /General Fund$/.test(f.name))?.id} />
          <Field label="Amount for the full year (KES)" name="amount" inputMode="decimal" required />
          <Select label="First month" name="startId" required options={months.map((m) => ({ value: m.id, label: m.name }))} defaultValue={months[0].id} />
          <label className="flex min-h-11 items-center gap-2 text-sm font-semibold sm:col-span-2"><input type="checkbox" name="reduce" defaultChecked className="h-5 w-5" /> If it starts later in the year, reduce the amount for the months left out</label>
        </ActionForm> : <p className="text-sm text-ink/70">These books need a chart of accounts and a fund first.</p>}
      </Card>}
    </div>
  );
}
