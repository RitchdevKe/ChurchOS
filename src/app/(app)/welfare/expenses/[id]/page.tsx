import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { expenseEvents, listExpenses } from "@/lib/welfare/queries";
import { CATEGORY_LABEL, EXPENSE_STATUS, PAID_BY, PAYMENT_METHODS, approvalLimit, countryName, money } from "@/lib/welfare/catalog";
import { ActionForm } from "@/components/ActionForm";
import { RegistrationTag } from "@/components/RegistrationTag";
import { Badge, Card, Field, NoAccess, btnDanger, btnMint, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { Select, opts } from "@/app/(app)/fleet/_sections/fields";
import { approveExpense, cancelExpense, payExpense, postWelfareExpense, rejectExpense } from "../../actions";
import { canOnEntity } from "@/lib/accounting/queries";

export const metadata = { title: "Welfare expense · Welfare" };

const STEP: Record<string, string> = {
  requested: "Requested", approved: "Approved", rejected: "Rejected", paid: "Paid", cancelled: "Cancelled", recorded: "Recorded (paid by others)",
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireContext();
  const p = ctx.principal;
  const tz = ctx.tenant.timezone;
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [exists] = await tx`SELECT 1 FROM welfare_expenses WHERE id = ${id}`;
    if (!exists) return null;
    const [e] = await listExpenses(tx, p, { id });
    if (!e) return { e: null } as const;
    const events = await expenseEvents(tx, id);
    const [fe] = await tx<{ unit: string | null }[]>`SELECT reporting_org_unit_id AS unit FROM financial_entities WHERE id = ${e.financial_entity_id}`;
    await audit(tx, { action: "welfare.expense.view_record", entityType: "welfare_expenses", entityId: id, actorUserId: ctx.user.id,
      details: { number: e.number } });
    return { e, events, booksUnit: fe?.unit ?? null } as const;
  });
  if (!data) notFound();
  if (!data.e) return <NoAccess />;
  const { e, events, booksUnit } = data;
  const at = { orgUnitId: e.org_unit_id, financialEntityId: e.financial_entity_id };
  const mine = e.requested_by === ctx.user.id;
  const st = EXPENSE_STATUS[e.status];
  const limit = approvalLimit(p.grants, "welfare.expense.approve", at);
  const overLimit = limit !== null && limit !== undefined && BigInt(e.amount_kes_minor) > limit;
  const back = e.domain === "education" ? { href: "/welfare?tab=expenses", label: "Education" } : { href: "/welfare/health-insurance?tab=bills", label: "Health insurance" };

  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Welfare <span className="mx-1 text-ice/50">›</span> <Link href={back.href} className="hover:underline">{back.label}</Link>
        </nav>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-black tracking-tight">{e.number}</h1>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        <p className="mt-1 text-sm text-ice/85">{CATEGORY_LABEL[e.category]} · {e.person} · {money(e.amount_minor, e.currency)}</p>
      </header>
      <RegistrationTag className="-mt-2 mb-5" refs={[{ kind: "person", id: e.person_id }, { kind: "org_unit", id: e.org_unit_id }]} />

      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          <Card title="Expense">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <dt className="text-ink/60">For</dt>
              <dd className="font-semibold">{e.person}
                {e.programme_id && <> · <Link href={`/welfare/studies/${e.programme_id}`} className="text-ocean underline">{e.institution_name}{e.country && e.country !== "KE" ? ` (${countryName(e.country)})` : ""}</Link></>}
              </dd>
              <dt className="text-ink/60">What</dt><dd>{CATEGORY_LABEL[e.category]}: {e.description}</dd>
              <dt className="text-ink/60">Payee</dt><dd>{e.payee}</dd>
              {e.invoice_ref && <><dt className="text-ink/60">Invoice</dt><dd>{e.invoice_ref}</dd></>}
              <dt className="text-ink/60">Date of the bill</dt><dd>{fmtDate(e.incurred_on)}</dd>
              <dt className="text-ink/60">Amount</dt><dd className="font-bold tabular-nums">{money(e.amount_minor, e.currency)}</dd>
              {e.currency !== "KES" && <><dt className="text-ink/60">In KES</dt><dd className="tabular-nums">{money(e.amount_kes_minor)} at {Number(e.fx_rate).toLocaleString("en-KE", { maximumFractionDigits: 6 })} KES per {e.currency}</dd></>}
              <dt className="text-ink/60">Paid by</dt><dd>{PAID_BY[e.paid_by]}{e.paid_by === "diocese" ? ` · from the ${e.books} books` : ""}</dd>
              {e.scheme && <><dt className="text-ink/60">Scheme</dt><dd>{e.scheme}</dd></>}
              {e.decision_note && <><dt className="text-ink/60">Approver&apos;s note</dt><dd>{e.decision_note}</dd></>}
              {e.payment_ref && <><dt className="text-ink/60">Payment</dt><dd>{PAYMENT_METHODS[e.payment_method ?? ""]} · {e.payment_ref}</dd></>}
            </dl>
          </Card>
          <Card title="History">
            <ol className="space-y-2 text-sm">
              {events.map((ev, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <span className="font-bold text-ocean">{STEP[ev.to_status] ?? ev.to_status}</span>
                  <span>by {ev.by ?? "system"}</span>
                  <span className="text-xs text-ink/50">{fmtDateTime(ev.at, tz)}</span>
                  {ev.note && <span className="w-full text-xs text-ink/70">{ev.note}</span>}
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <aside className="space-y-5">
          {e.status === "requested" && can(p, "welfare.expense.approve", at) && (
            mine ? <Card title="Approval"><p className="text-sm text-ink/70">You requested this expense, so another authorised person must approve it.</p></Card>
            : overLimit ? <Card title="Approval"><p className="text-sm text-ink/70">{money(e.amount_kes_minor)} is above your approval limit of {money(limit!)}. Someone with a higher limit (the Bishop) must approve it. You can still reject it.</p>
                <ActionForm action={rejectExpense.bind(null, id)} submitLabel="Reject" submitClassName={btnDanger} className="mt-4 space-y-2">
                  <label className={labelCls} htmlFor="rj-note">Why it is rejected</label>
                  <textarea id="rj-note" name="note" required minLength={3} maxLength={300} rows={2} className={inputCls} />
                </ActionForm></Card>
            : (
              <Card title="Decide">
                <p className="mb-3 text-sm text-ink/70">Your approval limit: {limit === null ? "no limit" : money(limit!)}. A third person records the payment.</p>
                <ActionForm action={approveExpense.bind(null, id)} submitLabel="Approve" submitClassName={btnMint} className="space-y-3">
                  <Field label="Note (optional)" name="note" id="ap-note" maxLength={300} />
                </ActionForm>
                <ActionForm action={rejectExpense.bind(null, id)} submitLabel="Reject" submitClassName={btnDanger} className="mt-4 space-y-2">
                  <label className={labelCls} htmlFor="rj-note">Why it is rejected</label>
                  <textarea id="rj-note" name="note" required minLength={3} maxLength={300} rows={2} className={inputCls} />
                </ActionForm>
              </Card>
            )
          )}
          {e.status === "approved" && can(p, "welfare.expense.pay", at) && (
            mine || e.decided_by === ctx.user.id
              ? <Card title="Payment"><p className="text-sm text-ink/70">You {mine ? "requested" : "approved"} this expense, so someone else records the payment.</p></Card>
              : (
                <Card title="Record payment">
                  <ActionForm action={payExpense.bind(null, id)} submitLabel="Mark as paid" submitClassName={btnMint} className="space-y-3"
                    confirm={`Record payment of ${money(e.amount_minor, e.currency)} to ${e.payee}?`}>
                    <Select label="Paid by" name="method" id="py-method" required placeholder="Choose..." options={opts(PAYMENT_METHODS)}
                      defaultValue={e.currency !== "KES" ? "international_wire" : undefined} />
                    <Field label="Reference" name="reference" id="py-ref" required placeholder="Bank, wire or M-Pesa reference" />
                  </ActionForm>
                </Card>
              )
          )}
          {["requested", "approved"].includes(e.status) && (mine || can(p, "welfare.expense.approve", at)) && can(p, "welfare.expense.create") && (
            <Card title="Cancel">
              <ActionForm action={cancelExpense.bind(null, id)} submitLabel="Cancel expense" submitClassName={btnDanger} className="space-y-2"
                confirm="Cancel this expense? It stays on record as cancelled.">
                <label className={labelCls} htmlFor="cn-note">Reason</label>
                <input id="cn-note" name="note" required minLength={3} maxLength={300} className={inputCls} />
              </ActionForm>
            </Card>
          )}
          <Card title="Record">
            <ul className="space-y-1 text-xs text-ink/70">
              <li>Requested by {e.requested_by_name}, {fmtDateTime(e.requested_at, tz)}</li>
              {e.decided_at && <li>{e.status === "rejected" ? "Rejected" : "Approved"} by {e.decided_by_name}, {fmtDateTime(e.decided_at, tz)}</li>}
              {e.paid_at && <li>Payment recorded by {e.paid_by_name}, {fmtDateTime(e.paid_at, tz)}</li>}
              {e.cancelled_at && <li>Cancelled {fmtDateTime(e.cancelled_at, tz)}</li>}
            </ul>
          </Card>
          {e.status === "paid" && (
            <Card title="Books">
              {e.journal_id ? (
                <p className="text-sm">Posted to {e.books} as journal{" "}
                  <Link href={`/accounting/journals/${e.journal_id}`} className="font-bold text-ocean underline">{e.journal_number}</Link>
                  {e.posted_at && <span className="text-xs text-ink/60"> · {fmtDateTime(e.posted_at, tz)}</span>}</p>
              ) : canOnEntity(p, "accounting.journal.post", { id: e.financial_entity_id, reporting_org_unit_id: booksUnit }) ? (
                <>
                  <p className="mb-3 text-sm text-ink/70">Not yet in the books. Posting debits the account for {CATEGORY_LABEL[e.category] ?? e.category} and credits the account it was paid from, {money(e.amount_kes_minor)} in {e.books}, using the posting mappings.</p>
                  <ActionForm action={postWelfareExpense.bind(null, id)} submitLabel="Post to the books" submitClassName={btnMint}
                    confirm={`Post ${money(e.amount_kes_minor)} to ${e.books}? A posted journal is corrected only by reversal.`} />
                </>
              ) : <p className="text-sm text-ink/70">Paid, not yet posted to {e.books}. The accountant posts it.</p>}
            </Card>
          )}
        </aside>
      </div>
    </>
  );
}
