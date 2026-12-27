import Link from "next/link";
import { can } from "@/lib/rbac/authz";
import { loadVehicles } from "@/lib/fleet/queries";
import { kes } from "@/lib/fleet/catalog";
import { PAYMENT_METHODS, PREMIUM_STATE, paymentRows, premiumRows, type PremiumRow } from "@/lib/fleet/premiums";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, btnPrimary, fmtDate } from "@/components/ui";
import { recordPremiumPayment, voidPremiumPayment } from "../insurance-actions";
import { ctxTx } from "./Fleet";
import { Select, opts, toMoneyInput } from "./fields";
import { VoidControl } from "./Logistics";

const plain = (n: bigint) => kes(n).replace("KES ", "");

/** Premiums: what each policy costs, what has been paid and when, and what is still owed. */
export async function PremiumsSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.insurance.view")) return <NoAccess />;
  const canPay = can(ctx.principal, "fleet.insurance.create");
  const { rows, payments } = await run(async (tx) => {
    const ids = (await loadVehicles(tx, ctx.principal, today, { permission: "fleet.insurance.view" })).map((v) => v.id);
    return { rows: await premiumRows(tx, ids, today), payments: await paymentRows(tx, ids) };
  });
  const open = rows.filter((r) => r.state === "overdue" || r.state === "owing")
    .sort((a, b) => (a.premium_due_on ?? "9999").localeCompare(b.premium_due_on ?? "9999"));
  const rest = rows.filter((r) => !open.includes(r));
  const sum = (list: PremiumRow[], f: (r: PremiumRow) => bigint) => list.reduce((a, r) => a + f(r), 0n);
  const overdue = open.filter((r) => r.state === "overdue");
  const insurers = [...new Set(open.map((r) => r.insurer))].map((insurer) => {
    const mine = open.filter((r) => r.insurer === insurer);
    return { insurer, policies: mine.length, balance: sum(mine, (r) => r.balance), overdue: sum(mine.filter((r) => r.state === "overdue"), (r) => r.balance) };
  }).sort((a, b) => Number(b.balance - a.balance));
  const paidThisYear = payments.filter((p) => !p.voided_at && p.paid_on.slice(0, 4) === today.slice(0, 4)).reduce((a, p) => a + BigInt(p.amount_minor), 0n);

  return (
    <div className="space-y-5">
      <SectionIntro text="The premium on each policy, every payment made towards it and the balance. This records payments already made to the insurer; it does not move money. The accountant enters each payment in the books under Bills to pay > Insurance to post." />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat label="Balance owing" value={plain(sum(open, (r) => r.balance))} hint={`KES, ${open.length} ${open.length === 1 ? "policy" : "policies"}`} />
        <Stat label="Overdue" value={plain(sum(overdue, (r) => r.balance))} hint={`KES, ${overdue.length} ${overdue.length === 1 ? "policy" : "policies"}`} />
        <Stat label={`Paid in ${today.slice(0, 4)}`} value={plain(paidThisYear)} hint="KES" />
        <Stat label="Not tracked" value={rows.filter((r) => r.state === "untracked").length} hint="Older policies with no payments" />
      </div>

      <section>
        <h2 className="mb-2 font-extrabold text-ocean">To pay</h2>
        {open.length === 0 ? <Card><p className="text-sm text-ink/70">No premium is owing.</p></Card> : (
          <ul className="grid gap-3 lg:grid-cols-2">{open.map((r) => <PremiumCard key={r.id} r={r} today={today} canPay={canPay} />)}</ul>
        )}
      </section>

      {insurers.length > 0 && (
        <Card title="Owed by insurer">
          <Table head={["Insurer", "Policies", "Overdue", "Balance"]}>
            {insurers.map((i) => (
              <tr key={i.insurer}><Td className="font-semibold">{i.insurer}</Td><Td className="tabular-nums">{i.policies}</Td>
                <Td className="tabular-nums">{kes(i.overdue)}</Td><Td className="font-bold tabular-nums">{kes(i.balance)}</Td></tr>
            ))}
          </Table>
        </Card>
      )}

      <Card title="Payments made">
        <Table head={["Date", "Vehicle", "Amount", "Method and reference", "Insurer", "Recorded by", ...(canPay ? [""] : [])]} empty="No premium payments recorded yet.">
          {payments.map((p) => (
            <tr key={p.id} className={p.voided_at ? "text-ink/50" : ""}>
              <Td className="whitespace-nowrap">{fmtDate(p.paid_on)}</Td><Td className="whitespace-nowrap font-semibold">{p.registration_no}</Td>
              <Td className={`whitespace-nowrap tabular-nums ${p.voided_at ? "line-through" : "font-bold"}`}>{kes(p.amount_minor)}</Td>
              <Td>{PAYMENT_METHODS[p.method]}<div className="font-mono text-xs text-ink/60">{p.reference}</div>{p.notes && <div className="text-xs">{p.notes}</div>}</Td>
              <Td>{p.insurer}<div className="font-mono text-xs text-ink/60">{p.policy_number}</div></Td><Td>{p.by}</Td>
              {canPay && <Td>{p.voided_at ? <span className="text-xs">Void: {p.void_reason}</span> : <VoidControl action={voidPremiumPayment.bind(null, p.id)} />}</Td>}
            </tr>
          ))}
        </Table>
      </Card>

      {rest.length > 0 && (
        <Card title="Paid, older and cancelled policies">
          <Table head={["Vehicle", "Insurer", "Period", "Premium", "Paid", "Status", ...(canPay ? [""] : [])]}>
            {rest.map((r) => (
              <tr key={r.id}>
                <Td className="whitespace-nowrap"><Link href={`/fleet/vehicles/${r.vehicle_id}`} className="font-black text-ocean hover:underline">{r.registration_no}</Link></Td>
                <Td>{r.insurer}<div className="font-mono text-xs text-ink/60">{r.policy_number}</div></Td>
                <Td>{fmtDate(r.start_date)} - {fmtDate(r.end_date)}</Td>
                <Td className="tabular-nums">{kes(r.total)}</Td><Td className="tabular-nums">{r.state === "untracked" ? "-" : kes(r.paid)}</Td>
                <Td><Badge tone={PREMIUM_STATE[r.state].tone}>{PREMIUM_STATE[r.state].label}</Badge></Td>
                {canPay && <Td>{r.state === "untracked" && <PayForm r={r} today={today} />}</Td>}
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}

function PremiumCard({ r, today, canPay }: { r: PremiumRow; today: string; canPay: boolean }) {
  const pct = r.total > 0n ? Number((r.paid * 100n) / r.total) : 0;
  return (
    <li className="rounded-2xl border border-ice-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/fleet/vehicles/${r.vehicle_id}`} className="text-lg font-black text-ocean hover:underline">{r.registration_no}</Link>
          <p className="text-sm text-ink/75">{r.insurer}</p>
          <p className="font-mono text-xs text-ink/60">{r.policy_number}</p>
        </div>
        <Badge tone={PREMIUM_STATE[r.state].tone}>{PREMIUM_STATE[r.state].label}</Badge>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
        <div><dt className="text-xs text-ink/65">Premium</dt><dd className="font-bold tabular-nums">{kes(r.total)}</dd></div>
        <div><dt className="text-xs text-ink/65">Paid</dt><dd className="font-bold tabular-nums">{kes(r.paid)}</dd></div>
        <div><dt className="text-xs text-ink/65">Balance</dt><dd className="font-black tabular-nums text-ocean">{kes(r.balance)}</dd></div>
      </dl>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-ice-200" role="img" aria-label={`${pct}% paid`}><div className="h-full bg-mint" style={{ width: `${pct}%` }} /></div>
      <p className="mt-2 text-xs text-ink/65">{r.premium_due_on ? `Due ${fmtDate(r.premium_due_on)}. ` : ""}Cover ends {fmtDate(r.end_date)}.</p>
      {canPay && <PayForm r={r} today={today} />}
    </li>
  );
}

function PayForm({ r, today }: { r: PremiumRow; today: string }) {
  const due = r.total - r.paid;
  return (
    <details className="mt-3">
      <summary className="flex min-h-11 cursor-pointer items-center font-bold text-ocean">Record a payment</summary>
      <ActionForm action={recordPremiumPayment.bind(null, r.id)} submitLabel="Save payment" submitClassName={`${btnPrimary} w-full`} className="mt-2 grid min-w-56 gap-3 sm:grid-cols-2">
        <Field label="Amount (KES)" name="amount" id={`pa-${r.id}`} required inputMode="decimal" defaultValue={toMoneyInput(due.toString())} />
        <Field label="Date paid" name="paidOn" id={`pd-${r.id}`} type="date" required defaultValue={today} max={today} />
        <Select label="Method" name="method" id={`pm-${r.id}`} options={opts(PAYMENT_METHODS)} defaultValue="bank_transfer" />
        <Field label="Reference or receipt no." name="reference" id={`pr-${r.id}`} required minLength={2} maxLength={80} />
        <Field label="Note (optional)" name="notes" id={`pn-${r.id}`} maxLength={300} className="sm:col-span-2" />
      </ActionForm>
    </details>
  );
}
