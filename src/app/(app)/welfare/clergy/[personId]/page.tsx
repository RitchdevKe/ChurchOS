import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { kes } from "@/lib/fleet/catalog";
import { todayIn } from "@/lib/fleet/queries";
import { ALLOWANCE_KINDS, CHOOSABLE, CLERGY, CLERGY_STATUS, deathOf, lastMonth, listAllowances, listClergy, monthLabel, statusHistory } from "@/lib/clergy/clergy";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, PageHeader, btnDanger, btnGhost, btnPrimary, fmtDate, fmtDateTime } from "@/components/ui";
import { Select, opts } from "../../../fleet/_sections/fields";
import { approveAllowance, cancelDeathReport, changeStatus, confirmDeath, endAllowance, rejectAllowance, reportDeath, requestAllowance } from "../actions";

export const metadata = { title: "Priest · Welfare" };
const summary = "flex min-h-11 cursor-pointer items-center text-sm font-bold text-ocean";

export default async function Page({ params }: { params: Promise<{ personId: string }> }) {
  const { personId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(personId)) notFound();
  const ctx = await requireContext();
  const p = ctx.principal;
  if (!can(p, CLERGY.view)) return <NoAccess />;
  const today = todayIn(ctx.tenant.timezone), month = today.slice(0, 7);
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [r] = await listClergy(tx, p, today, personId);
    if (!r) return null;
    const [own] = await tx`SELECT 1 FROM users WHERE id = ${ctx.user.id} AND person_id = ${personId}`;
    return { r, own: !!own, history: await statusHistory(tx, personId), allowances: await listAllowances(tx, p, { personId }), death: await deathOf(tx, personId) };
  });
  if (!data) notFound();
  const { r, own, history, allowances, death } = data;
  const alive = r.person_status !== "deceased";
  const edit = alive && can(p, CLERGY.create, { orgUnitId: r.unit_id }), approve = can(p, CLERGY.approve, { orgUnitId: r.unit_id });
  const status = r.status ? CLERGY_STATUS[r.status] : null;
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader title={r.name} subtitle={r.unit} crumbs={[{ label: "Priests", href: "/welfare/clergy" }]} actions={<Badge tone={status?.tone ?? "amber"}>{status?.label ?? "Status not recorded"}</Badge>} />

      {death?.status === "reported" && (
        <Card title="A death has been reported">
          <p className="text-sm">{death.reporter} reported that {r.name} died on <strong>{fmtDate(death.died_on)}</strong>.{death.reference && ` Reference: ${death.reference}.`}{death.note && ` ${death.note}`}</p>
          {approve && death.reported_by !== ctx.user.id ? (
            <>
              <p className="mt-3 text-sm">Confirming closes their login, ends their roles, appointments, studies, medical cover and allowances, returns their vehicles to the pool, and tells HR. It cannot be undone.</p>
              <ActionForm action={confirmDeath.bind(null, personId)} submitLabel="Confirm the death" submitClassName={`${btnDanger} min-h-11`} className="mt-3" confirm={`Confirm that ${r.name} died on ${fmtDate(death.died_on)}? This cannot be undone.`}>{null}</ActionForm>
            </>
          ) : <p className="mt-3 text-sm text-ink/75">Waiting for another authorised person to confirm it. Nothing has changed yet.</p>}
          {(approve || death.reported_by === ctx.user.id) && <details className="mt-3"><summary className={summary}>This report is wrong</summary>
            <ActionForm action={cancelDeathReport.bind(null, personId)} submitLabel="Cancel the report" submitClassName={btnGhost} className="space-y-3"><Field label="Reason" name="reason" id="cd-reason" required minLength={3} maxLength={300} /></ActionForm></details>}
        </Card>
      )}
      {death?.closure && (
        <Card title="After their death">
          <p className="mb-3 text-sm text-ink/75">Died {fmtDate(death.died_on)}. Confirmed by {death.decider}, {fmtDateTime(death.decided_at, ctx.tenant.timezone)}.</p>
          <div className="grid gap-5 md:grid-cols-2">
            <div><h3 className="font-bold text-ocean">Still to do</h3>{death.closure.todo.length ? <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm">{death.closure.todo.map((t) => <li key={t.text}>{t.href ? <Link href={t.href} className="font-semibold text-ocean underline underline-offset-2">{t.text}</Link> : t.text}</li>)}</ul> : <p className="mt-2 text-sm">Nothing.</p>}</div>
            <div><h3 className="font-bold text-ocean">Done</h3><ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm">{death.closure.done.map((t) => <li key={t}>{t}</li>)}</ul></div>
          </div>
        </Card>
      )}

      <Card title="Monthly allowances">
        <ul className="divide-y divide-ice-200">
          {allowances.map((a) => (
            <li key={a.id} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <span><span className="font-bold text-ocean">{ALLOWANCE_KINDS[a.kind]}</span>{a.status !== "approved" && <span className="ml-2"><Badge tone="amber">{a.status === "requested" ? "Waiting for approval" : "Rejected"}</Badge></span>}
                  <span className="block text-sm text-ink/75">{a.valid_to === a.valid_from ? "Stopped before it started" : `From ${monthLabel(a.valid_from.slice(0, 7))}${a.valid_to ? ` to ${monthLabel(lastMonth(a.valid_to))}` : ""}`}{a.note && `. ${a.note}`}</span>
                  <span className="block text-xs text-ink/65">Requested by {a.requester}{a.decider && `, ${a.status} by ${a.decider}`}{a.decision_note && `: ${a.decision_note}`}{a.end_reason && `. Stopped: ${a.end_reason}`}</span></span>
                <strong className="shrink-0 tabular-nums text-ocean">{kes(a.monthly_minor)}</strong>
              </div>
              {a.status === "requested" && approve && !own && a.requested_by !== ctx.user.id && (
                <div className="mt-2 flex flex-wrap items-start gap-3">
                  <ActionForm action={approveAllowance.bind(null, personId, a.id)} submitLabel="Approve" submitClassName={btnPrimary}>{null}</ActionForm>
                  <details><summary className={summary}>Reject</summary><ActionForm action={rejectAllowance.bind(null, personId, a.id)} submitLabel="Reject" submitClassName={btnDanger} className="space-y-3"><Field label="Reason" name="note" id={`rj-${a.id}`} required maxLength={300} /></ActionForm></details>
                </div>)}
              {edit && a.status === "approved" && !a.valid_to && <details><summary className={summary}>Stop this allowance</summary>
                <ActionForm action={endAllowance.bind(null, personId, a.id)} submitLabel="Stop" submitClassName={btnGhost} className="grid gap-3 sm:grid-cols-2"><Field label="Last month to pay" name="last" id={`last-${a.id}`} type="month" defaultValue={month} required /><Field label="Reason" name="reason" id={`why-${a.id}`} required minLength={3} maxLength={300} /></ActionForm></details>}
            </li>
          ))}
        </ul>
        {!allowances.length && <p className="text-sm text-ink/70">None recorded.</p>}
        {edit && <details className="mt-3 border-t border-ice-200 pt-2"><summary className={summary}>Add an allowance</summary>
          <ActionForm action={requestAllowance.bind(null, personId)} submitLabel="Send for approval" submitClassName={btnPrimary} resetOnSuccess className="grid gap-3 sm:grid-cols-2">
            <Select label="Allowance" name="kind" id="al-kind" required placeholder="Choose..." options={opts(ALLOWANCE_KINDS)} />
            <Field label="Amount a month (KES)" name="amount" id="al-amount" inputMode="decimal" required />
            <Field label="First month" name="from" id="al-from" type="month" defaultValue={month} required />
            <Field label="Note (optional)" name="note" id="al-note" maxLength={300} />
          </ActionForm></details>}
      </Card>

      <Card title="Status">
        <ol className="space-y-3">
          {history.map((h) => (
            <li key={h.id} className="border-l-2 border-mint pl-3 text-sm">
              <span className="font-bold text-ocean">{CLERGY_STATUS[h.status].label}</span>{h.place && `, ${h.place}`}
              <span className="block text-ink/75">From {fmtDate(h.valid_from)}{h.valid_to ? ` to ${fmtDate(h.valid_to)}` : ""}{h.expected_return_on && !h.valid_to ? `, expected back ${fmtDate(h.expected_return_on)}` : ""}</span>
              {(h.note || h.reference) && <span className="block">{[h.reference, h.note].filter(Boolean).join(". ")}</span>}
              <span className="block text-xs text-ink/65">Recorded by {h.by}</span>
            </li>
          ))}
        </ol>
        {!history.length && <p className="text-sm text-ink/70">Not recorded yet.</p>}
        {edit && <details className="mt-3 border-t border-ice-200 pt-2" open={!history.length}><summary className={summary}>Change status</summary>
          <ActionForm action={changeStatus.bind(null, personId)} submitLabel="Save status" submitClassName={btnPrimary} className="grid gap-3 sm:grid-cols-2">
            <Select label="New status" name="status" id="st-status" required placeholder="Choose..." options={opts(CHOOSABLE)} />
            <Field label="From" name="from" id="st-from" type="date" max={today} defaultValue={today} required />
            <Field label="Expected back (optional)" name="returnOn" id="st-back" type="date" />
            <Field label="Where (optional)" name="place" id="st-place" maxLength={200} placeholder="e.g. a university or residence" />
            <Field label="Letter or decree number (optional)" name="reference" id="st-ref" maxLength={100} />
            <Field label="Note (optional)" name="note" id="st-note" maxLength={500} hint="Do not record medical details." />
          </ActionForm></details>}
      </Card>

      {edit && !death && (
        <Card><details><summary className={summary}>Report a death</summary>
          <p className="mb-3 text-sm text-ink/75">Another authorised person must confirm it before anything changes.</p>
          <ActionForm action={reportDeath.bind(null, personId)} submitLabel="Report" submitClassName={btnDanger} className="grid gap-3 sm:grid-cols-2">
            <Field label="Date of death" name="diedOn" id="dd-on" type="date" max={today} required />
            <Field label="Reference (optional)" name="reference" id="dd-ref" maxLength={100} />
            <Field label="Note (optional)" name="note" id="dd-note" maxLength={500} className="sm:col-span-2" />
          </ActionForm></details></Card>
      )}
    </div>
  );
}
