import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { todayIn } from "@/lib/fleet/queries";
import { kes } from "@/lib/fleet/catalog";
import { can } from "@/lib/rbac/authz";
import { fundsAndUnits } from "@/lib/accounting/queries";
import { availableMinor, budgets, type Budget } from "@/lib/expenditure";
import {
  CONTACT, PARTY_KIND, SIDES, accountChoices, followUps, invoiceActions, invoiceLines, invoiceState, listInvoices, listPayments, parties, type InvoiceLine, type Side,
} from "@/lib/finance/invoices";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, PageHeader, Table, Td, btnDanger, btnGhost, btnPrimary, fmtDate, inputCls, labelCls } from "@/components/ui";
import { Select, opts, toMoneyInput } from "@/app/(app)/fleet/_sections/fields";
import { NoBooks, booksCtx } from "@/app/(app)/accounting/_sections/common";
import { addFollowUp, approveInvoice, createInvoice, rejectInvoice, requestWriteOff, voidInvoice, withdrawInvoice } from "../invoice-actions";
import { InvoiceForm } from "./InvoiceForm";
import { PaymentCards, accountHref } from "./Invoices";
import { PayForm } from "./PayForm";
import { PrintButton } from "./PrintButton";

export async function NewInvoicePage({ side, fe, party, request }: { side: Side; fe?: string; party?: string; request?: string }) {
  const s = SIDES[side], { ctx, run, entities, entity, today } = await booksCtx(fe, s.create);
  if (!entity) return can(ctx.principal, s.create) ? <NoBooks /> : <NoAccess />;
  const d = await run(async (tx) => ({
    people: await parties(tx, ctx.principal, side), accounts: await accountChoices(tx, entity.id, side), funds: (await fundsAndUnits(tx, entity.id)).funds,
    requests: side === "payable" ? await tx<{ id: string; purpose: string; amount: string }[]>`
      SELECT r.id, r.purpose, r.amount_minor::text AS amount FROM expense_requests r JOIN expense_budgets b ON b.id = r.budget_id
       WHERE b.financial_entity_id = ${entity.id} AND r.withdrawn_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.expense_request_id = r.id AND i.status IN ('submitted','approved')) ORDER BY r.submitted_at DESC LIMIT 200` : [],
  }));
  const problem = !d.people.length ? <>No {s.party} is registered yet. {side === "payable" && <>Add one under <Link href="/registration/partners" className="font-bold text-ocean underline">Suppliers &amp; donors</Link> first.</>}</>
    : !d.accounts.lines.length ? <>{entity.name} has no {side === "payable" ? "expense" : "income"} accounts yet. The accountant sets up the chart of accounts first.</> : null;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={side === "receivable" ? "New invoice" : "Enter a bill"} crumbs={[{ label: `${s.Doc}s`, href: `${s.base}?fe=${entity.id}` }, { label: "New" }]} />
      {entities.length > 1 && (
        <nav aria-label="Books" className="mb-4 flex flex-wrap gap-1.5">
          {entities.map((e) => <Link key={e.id} href={`${s.base}/new?fe=${e.id}`} aria-current={e.id === entity.id ? "true" : undefined}
            className={`flex min-h-11 items-center rounded-full border-2 px-3.5 text-xs font-bold sm:min-h-8 ${e.id === entity.id ? "border-ocean bg-ocean text-white" : "border-ocean/20 bg-white text-ocean"}`}>{e.name}</Link>)}
        </nav>
      )}
      {problem ? <Card><p className="text-sm text-ink/80">{problem}</p></Card> : (
        <InvoiceForm key={entity.id} action={createInvoice.bind(null, side, entity.id)} payable={side === "payable"} today={today} defaults={{ party, requestId: request }}
          parties={Object.entries(PARTY_KIND).map(([k, group]) => ({ group, options: d.people.filter((p) => p.kind === k).map((p) => ({ value: p.id, label: p.name })) })).filter((g) => g.options.length)}
          accounts={d.accounts.lines.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))} funds={d.funds.map((f) => ({ value: f.id, label: f.name }))}
          requests={d.requests.map((r) => ({ value: r.id, label: `${r.purpose} (${kes(r.amount)})` }))} />
      )}
    </div>
  );
}

/** A line without a fund counts against the General Fund, as in budgets(). */
const onBudget = (l: InvoiceLine, b: Budget) => l.account_id === b.account_id && (l.fund_id ? l.fund_id === b.fund_id : /General Fund$/.test(b.fund));

const Row = ({ k, children }: { k: string; children: React.ReactNode }) => <div><dt className="text-xs text-ink/65">{k}</dt><dd className="font-semibold">{children}</dd></div>;

export async function InvoicePage({ side, id }: { side: Side; id: string }) {
  const s = SIDES[side], ctx = await requireContext(), p = ctx.principal;
  if (!can(p, s.view)) return <NoAccess />;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const today = todayIn(ctx.tenant.timezone);
  const d = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [r] = await listInvoices(tx, p, { side, id });
    if (!r) return null;
    const lines = await invoiceLines(tx, id);
    const month = await tx<{ name: string }[]>`SELECT name FROM accounting_periods WHERE financial_entity_id = ${r.financial_entity_id} AND ${r.document_date}::date BETWEEN start_date AND end_date`;
    return {
      r, lines, payments: await listPayments(tx, p, { invoiceId: id }), notes: side === "receivable" ? await followUps(tx, id) : [], accounts: await accountChoices(tx, r.financial_entity_id, side),
      budget: side === "payable" && r.status === "submitted" ? (await budgets(tx)).filter((b) => b.financial_entity_id === r.financial_entity_id && b.approver && b.period === month[0]?.name && lines.some((l) => onBudget(l, b))) : [],
    };
  });
  if (!d) notFound();
  const { r } = d, a = invoiceActions(p, r), st = invoiceState(r, today), left = r.balance - r.pending;
  const seeBooks = can(p, "accounting.journal.view", { orgUnitId: r.reporting_org_unit_id, financialEntityId: r.financial_entity_id });
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="print:hidden"><PageHeader title={`${s.Doc} ${r.number}`} crumbs={[{ label: `${s.Doc}s`, href: `${s.base}?fe=${r.financial_entity_id}` }, { label: r.number }]} actions={side === "receivable" ? <PrintButton /> : undefined} /></div>

      {a.decide && (
        <Card title="Your approval">
          <p className="mb-3 text-sm text-ink/80">{r.creator} entered this. Approving it adds {kes(r.total)} to what {side === "receivable" ? `${r.party_name} owes` : "is owed to the supplier"} in the books of {r.entity}.</p>
          {d.budget.map((b) => {
            const after = availableMinor(b) - d.lines.filter((l) => onBudget(l, b)).reduce((x, l) => x + BigInt(l.amount_minor), 0n);
            return <p key={b.id} className={`mb-3 rounded-lg px-3 py-2 text-sm font-semibold ${after < 0n && !r.expense_request_id ? "bg-amber-50 text-amber-900" : "bg-ice text-ocean"}`}>{b.account}: {kes(availableMinor(b))} left in the {b.period} budget{r.expense_request_id ? ", with this request already set aside." : after < 0n ? `. This bill goes over by ${kes(-after)}.` : "."}</p>;
          })}
          <div className="grid gap-4 sm:grid-cols-2">
            <ActionForm action={approveInvoice.bind(null, r.id)} submitLabel="Approve" submitClassName={`${btnPrimary} w-full`}><input name="note" maxLength={300} placeholder="Note (optional)" aria-label="Note" className={inputCls} /></ActionForm>
            <ActionForm action={rejectInvoice.bind(null, r.id)} submitLabel="Reject" submitClassName={`${btnDanger} w-full !text-sm`}><input name="note" required minLength={3} maxLength={300} placeholder="Why?" aria-label="Reason for rejecting" className={inputCls} /></ActionForm>
          </div>
        </Card>
      )}

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><p className="text-sm text-ink/70">{side === "receivable" ? `From ${r.entity} to` : `To ${r.entity} from`}</p><h2 className="text-xl font-black text-ocean">{r.party_name}</h2><p className="text-sm">{r.description}</p></div>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <Row k={s.Doc}>{r.number}</Row><Row k="Date">{fmtDate(r.document_date)}</Row><Row k="Pay by">{fmtDate(r.due_date)}</Row>
          {r.external_ref && <Row k="Supplier's number">{r.external_ref}</Row>}{r.tax_ref && <Row k="eTIMS number">{r.tax_ref}</Row>}
        </dl>
        <ul className="mt-4 divide-y divide-ice-200 border-y border-ice-200">
          {d.lines.map((l) => (
            <li key={l.id} className="flex justify-between gap-4 py-3 text-sm">
              <span><span className="block font-semibold">{l.description}</span>
                {l.full_minor && <span className="block text-xs text-ink/70">{fmtDate(l.charged_from)} to {fmtDate(l.charged_to)}, part of {kes(l.full_minor)} for {fmtDate(l.period_from)} to {fmtDate(l.period_to)}</span>}
                <span className="block text-xs text-ink/65 print:hidden">{l.account}{l.fund ? `, ${l.fund}` : ""}</span></span>
              <span className="shrink-0 font-bold tabular-nums">{kes(l.amount_minor)}</span>
            </li>
          ))}
        </ul>
        <dl className="ml-auto mt-3 max-w-xs space-y-1 text-sm">
          <div className="flex justify-between"><dt>Total</dt><dd className="font-bold tabular-nums">{kes(r.total)}</dd></div>
          {r.status === "approved" && <>
            <div className="flex justify-between"><dt>Settled</dt><dd className="tabular-nums">{kes(r.paid)}</dd></div>
            {r.pending > 0n && <div className="flex justify-between print:hidden"><dt>Waiting for approval or payment</dt><dd className="tabular-nums">{kes(r.pending)}</dd></div>}
            <div className="flex justify-between text-base font-black text-ocean"><dt>Balance</dt><dd className="tabular-nums">{kes(r.balance)}</dd></div>
          </>}
        </dl>
        <div className="mt-4 space-y-1 text-xs text-ink/70 print:hidden">
          <p>Entered by {r.creator}.{r.decider && ` ${r.status === "rejected" ? "Rejected" : "Approved"} by ${r.decider} on ${fmtDate(r.decided_at)}.`}{r.decision_note && ` "${r.decision_note}"`}</p>
          {r.status === "void" && <p>Voided by {r.voider} on {fmtDate(r.voided_at)}: {r.void_reason}</p>}
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            <Link href={accountHref(side, r.financial_entity_id, r.party_id)} className="py-2 font-bold text-ocean underline">Full account with {r.party_name}</Link>
            {seeBooks && r.journal_id && <Link href={`/accounting/journals/${r.journal_id}?fe=${r.financial_entity_id}`} className="py-2 font-bold text-ocean underline">Entry in the books</Link>}
          </p>
        </div>
      </Card>

      <div className="space-y-5 print:hidden">
        {a.pay && <Card title={side === "receivable" ? "Record money received" : "Pay this bill"}><PayForm side={side} entityId={r.financial_entity_id} partyId={r.party_id} open={[r]} money={d.accounts.money} today={today} /></Card>}
        {d.payments.length > 0 && <section><h2 className="mb-2 font-extrabold text-ocean">Payments</h2><PaymentCards rows={d.payments} /></section>}
        {side === "receivable" && (a.chase || d.notes.length > 0) && (
          <Card title="Following up the debt">
            {d.notes.length > 0 && <ul className="mb-4 space-y-3">{d.notes.map((n) => (
              <li key={n.id} className="border-l-4 border-mint pl-3 text-sm"><p>{n.note}</p>{n.promised_on && <p className="font-bold text-ocean">Promised to pay by {fmtDate(n.promised_on)}{n.promised_on < today && r.balance > 0n ? " (not kept in full)" : ""}</p>}<p className="text-xs text-ink/65">{CONTACT[n.how]}, {fmtDate(n.contacted_on)}, {n.by}</p></li>
            ))}</ul>}
            {a.chase && <ActionForm action={addFollowUp.bind(null, r.id)} submitLabel="Save note" className="grid gap-3 sm:grid-cols-3">
              <Select label="How" name="how" options={opts(CONTACT)} defaultValue="call" />
              <Field label="Date" name="on" id="fu-on" type="date" required defaultValue={today} max={today} />
              <Field label="Promised to pay by" name="promised" type="date" />
              <div className="sm:col-span-3"><label htmlFor="fu-note" className={labelCls}>What was said</label><textarea id="fu-note" name="note" required minLength={3} maxLength={500} rows={2} className={inputCls} /></div>
            </ActionForm>}
          </Card>
        )}
        {(a.withdraw || a.void || a.writeOff) && (
          <Card title="Other actions">
            {a.withdraw && <ActionForm action={withdrawInvoice.bind(null, r.id)} submitLabel={`Withdraw this ${s.doc}`} submitClassName={btnGhost} confirm={`Withdraw this ${s.doc}?`} />}
            {a.writeOff && <details><summary className="flex min-h-11 cursor-pointer items-center font-bold text-ocean">Write off this debt</summary>
              <p className="mb-3 text-sm text-ink/70">Use this only when it will never be paid. Another person must approve it.</p>
              <ActionForm action={requestWriteOff.bind(null, r.id)} submitLabel="Ask for approval" className="grid gap-3 sm:grid-cols-2">
                <Field label="Amount (KES)" name="amount" inputMode="decimal" required defaultValue={toMoneyInput(left.toString())} />
                <Select label="Expense account" name="account" required placeholder="Choose..." options={d.accounts.expenses.map((x) => ({ value: x.id, label: `${x.code} ${x.name}` }))} defaultValue={d.accounts.expenses.find((x) => x.code === "5095")?.id} />
                <Field label="Reason" name="note" id="wo-note" required minLength={3} maxLength={300} className="sm:col-span-2" />
              </ActionForm></details>}
            {a.void && <details><summary className="flex min-h-11 cursor-pointer items-center font-bold text-red-800">Void this {s.doc}</summary>
              <p className="mb-3 text-sm text-ink/70">Use this when it was a mistake. It stays on record, and the books are corrected on the date you give.</p>
              <ActionForm action={voidInvoice.bind(null, r.id)} submitLabel="Void it" submitClassName={btnDanger} confirm={`Void ${r.number}?`} className="grid gap-3 sm:grid-cols-2">
                <Field label="Date" name="date" id="vd" type="date" required defaultValue={today} min={r.document_date} max={today} /><Field label="Reason" name="reason" required minLength={3} maxLength={300} />
              </ActionForm></details>}
          </Card>
        )}
      </div>
    </div>
  );
}
