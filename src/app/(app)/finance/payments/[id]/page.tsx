import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { todayIn } from "@/lib/fleet/queries";
import { kes } from "@/lib/fleet/catalog";
import { PAY_METHODS, PAY_STATUS, SIDES, listPayments, paymentActions } from "@/lib/finance/invoices";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, PageHeader, btnDanger, btnGhost, btnPrimary, fmtDate, inputCls } from "@/components/ui";
import { Select, opts } from "@/app/(app)/fleet/_sections/fields";
import { approvePayment, recordPaid, rejectPayment, voidPayment, withdrawPayment } from "../../invoice-actions";
import { PrintButton } from "../../_sections/PrintButton";

export const metadata = { title: "Payment · Finance" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const [ctx, { id }] = await Promise.all([requireContext(), params]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [y] = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => listPayments(tx, ctx.principal, { id }));
  if (!y) notFound();
  const s = SIDES[y.side], a = paymentActions(ctx.principal, y), today = todayIn(ctx.tenant.timezone), off = y.kind === "write_off", out = y.side === "payable";
  const label = off && y.status === "paid" ? "Written off" : !out && y.status === "paid" ? "Received" : PAY_STATUS[y.status].label;
  const steps = [
    { t: out || off ? "Asked for" : "Recorded", who: y.creator, at: y.created_at },
    ...(y.decider ? [{ t: y.status === "rejected" ? "Rejected" : "Approved", who: y.decider, at: y.decided_at }] : []),
    ...(out && y.payer ? [{ t: "Recorded as paid", who: y.payer, at: y.paid_on }] : []),
    ...(y.voider ? [{ t: `Voided: ${y.void_reason}`, who: y.voider, at: y.voided_at }] : []),
  ];
  const seeBooks = can(ctx.principal, "accounting.journal.view", { orgUnitId: y.reporting_org_unit_id, financialEntityId: y.financial_entity_id });
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="print:hidden"><PageHeader title={`${off ? "Write-off" : out ? "Payment" : "Receipt"} ${y.number}`} crumbs={[{ label: `${s.Doc}s`, href: `${s.base}?tab=payments&fe=${y.financial_entity_id}` }, { label: y.number }]}
        actions={!out && !off && y.status === "paid" ? <PrintButton /> : undefined} /></div>
      <Card>
        <div className="flex items-start justify-between gap-3">
          <div><p className="text-sm text-ink/70">{off ? "Debt of" : out ? `${y.entity} pays` : `${y.entity} received from`}</p><h2 className="text-xl font-black text-ocean">{y.party_name}</h2></div>
          <Badge tone={PAY_STATUS[y.status].tone}>{label}</Badge>
        </div>
        <p className="mt-3 text-3xl font-black tabular-nums text-ocean">{kes(y.amount_minor)}</p>
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div className="hidden print:block"><dt className="text-xs">Receipt</dt><dd className="font-semibold">{y.number}</dd></div>
          {y.paid_on && <div><dt className="text-xs text-ink/65">Date</dt><dd className="font-semibold">{fmtDate(y.paid_on)}</dd></div>}
          {y.method && <div><dt className="text-xs text-ink/65">Method</dt><dd className="font-semibold">{PAY_METHODS[y.method]}</dd></div>}
          {y.reference && <div><dt className="text-xs text-ink/65">Reference</dt><dd className="font-semibold">{y.reference}</dd></div>}
          <div className="print:hidden"><dt className="text-xs text-ink/65">{off ? "Charged to" : out ? "Paid from" : "Received into"}</dt><dd className="font-semibold">{y.account}</dd></div>
        </dl>
        <ul className="mt-4 divide-y divide-ice-200 border-y border-ice-200 text-sm">
          {y.invoices.map((i) => <li key={i.id} className="flex justify-between gap-3 py-1"><Link href={`${s.base}/${i.id}`} className="py-2 font-bold text-ocean underline">{i.number}</Link><span className="py-2 tabular-nums">{kes(i.amount)}</span></li>)}
        </ul>
        {y.note && <p className="mt-3 text-sm">{y.note}</p>}
        {y.decision_note && <p className="mt-2 text-sm">Approver&apos;s note: {y.decision_note}</p>}
        {seeBooks && y.journal_id && <Link href={`/accounting/journals/${y.journal_id}?fe=${y.financial_entity_id}`} className="mt-2 inline-block py-2 text-sm font-bold text-ocean underline print:hidden">Entry in the books</Link>}
      </Card>

      <div className="space-y-5 print:hidden">
        {a.decide && (
          <Card title="Your approval">
            <p className="mb-3 text-sm text-ink/80">{off ? "Approving takes this debt off the books as an expense." : "Check the bill first. Once you approve, someone else sends the money and records it."}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <ActionForm action={approvePayment.bind(null, id)} submitLabel="Approve" submitClassName={`${btnPrimary} w-full`}><input name="note" maxLength={300} placeholder="Note (optional)" aria-label="Note" className={inputCls} /></ActionForm>
              <ActionForm action={rejectPayment.bind(null, id)} submitLabel="Reject" submitClassName={`${btnDanger} w-full !text-sm`}><input name="note" required minLength={3} maxLength={300} placeholder="Why?" aria-label="Reason for rejecting" className={inputCls} /></ActionForm>
            </div>
          </Card>
        )}
        {a.record && (
          <Card title="Record that it was paid">
            <p className="mb-3 text-sm text-ink/80">Church OS does not send money. Pay {y.party_name} from the bank or M-Pesa first, then enter the details here.</p>
            <ActionForm action={recordPaid.bind(null, id)} submitLabel="Save as paid" submitClassName={`${btnPrimary} w-full sm:w-auto`} className="grid gap-3 sm:grid-cols-3">
              <Field label="Date paid" name="paidOn" type="date" required defaultValue={today} max={today} />
              <Select label="Method" name="method" options={opts(PAY_METHODS)} defaultValue={y.method} />
              <Field label="Cheque or transaction no." name="reference" required minLength={2} maxLength={80} />
            </ActionForm>
          </Card>
        )}
        <Card title="Steps">
          <ol className="space-y-3">{steps.map((x, i) => <li key={i} className="border-l-4 border-mint pl-3 text-sm"><p className="font-bold">{x.t}</p><p className="text-xs text-ink/65">{x.who}, {fmtDate(x.at)}</p></li>)}</ol>
        </Card>
        {a.withdraw && <ActionForm action={withdrawPayment.bind(null, id)} submitLabel="Withdraw this request" submitClassName={btnGhost} confirm="Withdraw this request?" />}
        {a.void && (
          <details className="rounded-2xl border border-ice-200 bg-white px-4 py-2"><summary className="flex min-h-11 cursor-pointer items-center font-bold text-red-800">Void this {off ? "write-off" : "payment"}</summary>
            <p className="mb-3 text-sm text-ink/70">Use this for a mistake or a bounced cheque. The {s.doc} becomes owing again and the books are corrected.</p>
            <ActionForm action={voidPayment.bind(null, id)} submitLabel="Void it" submitClassName={btnDanger} confirm={`Void ${y.number}?`} className="grid gap-3 pb-3 sm:grid-cols-2">
              <Field label="Date" name="date" type="date" required defaultValue={today} min={y.paid_on ?? undefined} max={today} /><Field label="Reason" name="reason" required minLength={3} maxLength={300} />
            </ActionForm></details>
        )}
      </div>
    </div>
  );
}
