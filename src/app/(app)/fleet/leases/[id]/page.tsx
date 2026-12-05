import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { leaseEvents, leaseReceipts, listLeases } from "@/lib/fleet/lease-queries";
import { odometers } from "@/lib/fleet/ops-queries";
import { isoToLocal } from "@/lib/fleet/ops";
import { kes } from "@/lib/fleet/catalog";
import { DIRECTIONS, LEASE_STATUS, LESSEE_KINDS, RATE_BASES, RECEIPT_KINDS, RECEIPT_METHODS, leaseCharge } from "@/lib/fleet/leasing";
import { ActionForm } from "@/components/ActionForm";
import { RegistrationTag } from "@/components/RegistrationTag";
import { Badge, Card, Field, NoAccess, Table, Td, btnDanger, btnMint, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import {
  approveLease, cancelLease, closeLease, handOverLease, postLease, recordLeaseReceipt, rejectLease, takeBackLease, voidLeaseReceipt,
} from "../../lease-actions";
import { canOnEntity } from "@/lib/accounting/queries";
import { Select, opts } from "../../_sections/fields";
import { VoidControl } from "../../_sections/Logistics";
import { lessee, lessor, rateText } from "../../_sections/Leasing";

export const metadata = { title: "Lease · Fleet" };

const STEP: Record<string, string> = {
  requested: "Requested", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled", active: "Handed over", returned: "Returned", closed: "Closed",
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireContext();
  const p = ctx.principal;
  const tz = ctx.tenant.timezone;
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [exists] = await tx`SELECT 1 FROM vehicle_leases WHERE id = ${id}`;
    if (!exists) return null;
    const [l] = await listLeases(tx, p, { id });
    if (!l) return { l: null } as const;
    const [events, receipts, odo, books] = await Promise.all([leaseEvents(tx, id), leaseReceipts(tx, id), odometers(tx, [l.vehicle_id]),
      tx<{ id: string; name: string; reporting_org_unit_id: string | null }[]>`
        SELECT fe.id, fe.name, fe.reporting_org_unit_id FROM org_unit_financial_entities m JOIN financial_entities fe ON fe.id = m.financial_entity_id
         WHERE m.org_unit_id = ${l.org_unit_id} AND (m.valid_to IS NULL OR m.valid_to > current_date) ORDER BY m.valid_from DESC LIMIT 1`]);
    return { l, events, receipts, odo: odo.get(l.vehicle_id) ?? null, books: books[0] ?? null } as const;
  });
  if (!data) notFound();
  if (!data.l) return <NoAccess />;
  const { l, events, receipts, odo, books } = data;
  const at = { orgUnitId: l.org_unit_id };
  const mine = l.requested_by === ctx.user.id;
  const st = LEASE_STATUS[l.status];
  const nowLocal = isoToLocal(new Date(), tz);
  const today = nowLocal.slice(0, 10);
  const due = BigInt(l.amount_due_minor), got = BigInt(l.received_minor);
  // What the charge would be if the vehicle came back now (a guide for the person taking it back).
  const estimate = l.status === "active" && l.handed_over_at
    ? leaseCharge(l.rate_basis, BigInt(l.rate_minor), new Date(l.handed_over_at), new Date(), 0) : null;
  const canMoney = can(p, "fleet.lease_receipt.create", at);

  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Fleet <span className="mx-1 text-ice/50">›</span> <Link href="/fleet/leasing?tab=leases" className="hover:underline">Associations &amp; leasing</Link>
        </nav>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-black tracking-tight">{l.number}</h1>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        <p className="mt-1 text-sm text-ice/85">{l.registration_no} · {l.make} {l.model} · {lessor(l)} → {lessee(l)}</p>
      </header>
      <RegistrationTag className="-mt-2 mb-5" refs={[{ kind: "vehicle", id: l.vehicle_id }, { kind: "association", id: l.lessor_association_id },
        { kind: "association", id: l.lessee_association_id }, { kind: "org_unit", id: l.org_unit_id }]} />

      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          <Card title="Terms">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <dt className="text-ink/60">Kind</dt><dd className="font-semibold">{DIRECTIONS[l.direction]}</dd>
              <dt className="text-ink/60">Lessor</dt><dd>{lessor(l)}</dd>
              <dt className="text-ink/60">Lessee</dt><dd>{lessee(l)} <span className="text-xs text-ink/60">({LESSEE_KINDS[l.lessee_kind].toLowerCase()}{l.lessee_phone ? `, ${l.lessee_phone}` : ""})</span></dd>
              <dt className="text-ink/60">Answers to</dt><dd>{l.unit}</dd>
              <dt className="text-ink/60">Purpose</dt><dd>{l.purpose}</dd>
              <dt className="text-ink/60">Period</dt><dd>{fmtDateTime(l.start_at, tz)} to {fmtDateTime(l.end_at, tz)}</dd>
              <dt className="text-ink/60">Rate</dt><dd className="font-semibold">{rateText(l)}</dd>
              <dt className="text-ink/60">Deposit</dt><dd>{BigInt(l.deposit_minor) > 0n ? kes(l.deposit_minor) : "None"}</dd>
              <dt className="text-ink/60">Driver</dt><dd>{l.driver_provided ? "Provided with the vehicle" : "The lessee drives"}</dd>
              <dt className="text-ink/60">Fuel</dt><dd>Paid by the {l.fuel_by}</dd>
              {l.decision_note && <><dt className="text-ink/60">Decision note</dt><dd>{l.decision_note}</dd></>}
              {l.handed_over_at && <><dt className="text-ink/60">Handed over</dt><dd>{fmtDateTime(l.handed_over_at, tz)} · {l.handover_odometer?.toLocaleString("en-KE")} km{l.handover_note ? ` · ${l.handover_note}` : ""}</dd></>}
              {l.returned_at && <><dt className="text-ink/60">Returned</dt><dd>{fmtDateTime(l.returned_at, tz)} · {l.return_odometer?.toLocaleString("en-KE")} km{l.return_note ? ` · ${l.return_note}` : ""}</dd></>}
              {l.distance_km != null && <><dt className="text-ink/60">Distance</dt><dd className="font-bold">{l.distance_km.toLocaleString("en-KE")} km</dd></>}
            </dl>
          </Card>
          {l.charge_minor != null && (
            <Card title="Amount due">
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <dt className="text-ink/60">Charge</dt>
                <dd className="tabular-nums">{kes(l.charge_minor)} <span className="text-xs text-ink/60">({l.rate_basis === "free" ? "free" : l.rate_basis === "fixed" ? "fixed" : `${Number(l.charge_units).toLocaleString("en-KE")} × ${kes(l.rate_minor)}`})</span></dd>
                {l.extra_charges_minor && <><dt className="text-ink/60">Extra charges</dt><dd className="tabular-nums">{kes(l.extra_charges_minor)} <span className="text-xs text-ink/60">{l.extra_charges_note}</span></dd></>}
                <dt className="text-ink/60">Total due</dt><dd className="font-black tabular-nums">{kes(due)}</dd>
                <dt className="text-ink/60">Received (net)</dt><dd className="tabular-nums">{kes(got)}</dd>
                <dt className="text-ink/60">Balance</dt>
                <dd className={`font-bold tabular-nums ${due - got !== 0n ? "text-amber-700" : "text-emerald-700"}`}>{due - got < 0n ? `${kes(got - due)} to refund` : kes(due - got)}</dd>
              </dl>
            </Card>
          )}
          <Card title="Money received">
            <Table head={["Date", "Kind", "Amount", "Method", "Reference", "By", ""]} empty="Nothing received yet.">
              {receipts.map((r) => (
                <tr key={r.id} className={r.voided_at ? "text-ink/40 line-through" : ""}>
                  <Td>{fmtDate(r.received_on, tz)}</Td><Td>{RECEIPT_KINDS[r.kind]}</Td>
                  <Td className="tabular-nums">{r.kind === "refund" ? `-${kes(r.amount_minor)}` : kes(r.amount_minor)}</Td>
                  <Td>{RECEIPT_METHODS[r.method]}</Td><Td className="font-mono text-xs">{r.reference}</Td><Td>{r.by}</Td>
                  <Td className="no-underline">{r.voided_at ? <span className="text-xs">{r.void_reason}</span>
                    : canMoney && l.status !== "closed" ? <VoidControl action={voidLeaseReceipt.bind(null, r.id)} /> : null}</Td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="History">
            <ol className="space-y-2 text-sm">
              {events.map((e, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <span className="font-bold text-ocean">{STEP[e.to_status] ?? e.to_status}</span>
                  <span>by {e.by ?? "system"}</span>
                  <span className="text-xs text-ink/50">{fmtDateTime(e.at, tz)}</span>
                  {e.note && <span className="w-full text-xs text-ink/70">{e.note}</span>}
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <aside className="space-y-5">
          {l.status === "requested" && can(p, "fleet.lease.approve", at) && (
            mine ? <Card title="Approval"><p className="text-sm text-ink/70">You requested this lease, so another authorised person must decide it.</p></Card> : (
              <Card title="Decide">
                <p className="mb-3 text-sm text-ink/70">Approving checks that the vehicle is insured for the whole lease and is not booked for a trip or another lease.</p>
                <ActionForm action={approveLease.bind(null, id)} submitLabel="Approve lease" submitClassName={btnMint} className="space-y-3">
                  <Field label="Note (optional)" name="note" id="al-note" maxLength={300} />
                </ActionForm>
                <ActionForm action={rejectLease.bind(null, id)} submitLabel="Reject" submitClassName={btnDanger} className="mt-4 space-y-2">
                  <label className={labelCls} htmlFor="rl-note">Why it is rejected</label>
                  <textarea id="rl-note" name="note" required minLength={3} maxLength={300} rows={2} className={inputCls} />
                </ActionForm>
              </Card>
            )
          )}
          {l.status === "approved" && can(p, "fleet.lease.post", at) && (
            <Card title="Hand the vehicle over">
              <ActionForm action={handOverLease.bind(null, id)} submitLabel="Record handover" submitClassName={btnMint} className="space-y-3">
                <Field label="Handed over at" name="handedOverAt" id="ho-at" type="datetime-local" required defaultValue={nowLocal} max={nowLocal} />
                <Field label="Odometer (km)" name="odometer" id="ho-odo" required inputMode="numeric" defaultValue={odo?.reading ?? ""}
                  hint={odo ? `Last reading ${odo.reading.toLocaleString("en-KE")} km, ${fmtDateTime(odo.at, tz)}` : "No earlier reading"} />
                <Field label="Condition note (optional)" name="note" id="ho-note" maxLength={300} placeholder="e.g. Full tank, spare tyre, no dents" />
              </ActionForm>
            </Card>
          )}
          {l.status === "active" && can(p, "fleet.lease.post", at) && (
            <Card title="Take the vehicle back">
              {estimate && <p className="mb-3 text-xs text-ink/70">If it came back now: {estimate.text} = {kes(estimate.chargeMinor)}{l.rate_basis === "per_km" ? " (per km is computed from the readings)" : ""}.</p>}
              <ActionForm action={takeBackLease.bind(null, id)} submitLabel="Record return" submitClassName={btnMint} className="space-y-3">
                <Field label="Returned at" name="returnedAt" id="tb-at" type="datetime-local" required defaultValue={nowLocal} max={nowLocal} />
                <Field label="Odometer (km)" name="odometer" id="tb-odo" required inputMode="numeric" hint={`Handed over at ${l.handover_odometer?.toLocaleString("en-KE")} km`} />
                <Field label="Extra charges (KES)" name="extras" id="tb-extra" inputMode="decimal" placeholder="0" />
                <Field label="What the extras are for" name="extrasNote" id="tb-extra-note" maxLength={300} placeholder="e.g. Broken side mirror" />
                <Field label="Condition note (optional)" name="note" id="tb-note" maxLength={500} />
              </ActionForm>
            </Card>
          )}
          {["approved", "active", "returned"].includes(l.status) && canMoney && (
            <Card title="Record money">
              <ActionForm action={recordLeaseReceipt.bind(null, id)} submitLabel="Record" submitClassName={btnMint} className="space-y-3">
                <Select label="Kind" name="kind" id="lr-kind" defaultValue={l.status === "returned" ? (due - got < 0n ? "refund" : "payment") : "deposit"} options={opts(RECEIPT_KINDS)} />
                <Field label="Amount (KES)" name="amount" id="lr-amt" required inputMode="decimal"
                  defaultValue={l.status === "returned" && due !== got ? ((due > got ? Number(due - got) : Number(got - due)) / 100).toFixed(2)
                    : l.status === "approved" && got === 0n && BigInt(l.deposit_minor) > 0n ? (Number(l.deposit_minor) / 100).toFixed(2) : ""} />
                <Field label="Received on" name="receivedOn" id="lr-on" type="date" required defaultValue={today} max={today} />
                <Select label="Method" name="method" id="lr-method" defaultValue="mpesa" options={opts(RECEIPT_METHODS)} />
                <Field label="Reference" name="reference" id="lr-ref" required maxLength={60} placeholder="M-Pesa code, slip or cheque no." />
              </ActionForm>
            </Card>
          )}
          {l.status === "returned" && can(p, "fleet.lease.post", at) && (
            <Card title="Close the lease">
              <p className="mb-3 text-sm text-ink/70">{due === got ? "The money received equals the amount due." : "A lease closes only when the money received equals the amount due."}</p>
              <ActionForm action={closeLease.bind(null, id)} submitLabel="Close lease" submitClassName={btnMint} className="space-y-3"
                confirm="Close this lease? Its money can no longer change.">
                <Field label="Note (optional)" name="note" id="cl-note" maxLength={300} />
              </ActionForm>
            </Card>
          )}
          {l.status === "closed" && due > 0n && (
            <Card title="Books">
              {l.journal_id ? (
                <p className="text-sm">Posted to {l.books} as journal{" "}
                  {can(p, "accounting.journal.view") ? <Link href={`/accounting/journals/${l.journal_id}`} className="font-bold text-ocean underline">{l.journal_number}</Link>
                    : <span className="font-bold">{l.journal_number}</span>}
                  {l.posted_at && <span className="text-xs text-ink/60"> · {fmtDateTime(l.posted_at, tz)}</span>}</p>
              ) : books && canOnEntity(p, "accounting.journal.post", books) ? (
                <>
                  <p className="mb-3 text-sm text-ink/70">Not yet in the books. Posting debits the accounts the money came into and credits lease income{l.lessor_kind === "association" ? " held for the association" : ""}: {kes(due)} in {books.name}.</p>
                  <ActionForm action={postLease.bind(null, id)} submitLabel="Post to the books" submitClassName={btnMint}
                    confirm={`Post ${kes(due)} to ${books.name}? A posted journal is corrected only by reversal.`} />
                </>
              ) : <p className="text-sm text-ink/70">Closed, not yet posted{books ? ` to ${books.name}` : ""}. The accountant posts it.</p>}
            </Card>
          )}
          {["requested", "approved"].includes(l.status) && (mine || can(p, "fleet.lease.approve", at)) && can(p, "fleet.lease.create") && (
            <Card title="Cancel">
              <ActionForm action={cancelLease.bind(null, id)} submitLabel="Cancel lease" submitClassName={btnDanger} className="space-y-2"
                confirm="Cancel this lease? It stays on record as cancelled.">
                <label className={labelCls} htmlFor="cn-note">Reason</label>
                <input id="cn-note" name="note" required minLength={3} maxLength={300} className={inputCls} />
              </ActionForm>
            </Card>
          )}
          <Card title="Record">
            <ul className="space-y-1 text-xs text-ink/70">
              <li>Requested by {l.requested_by_name}, {fmtDateTime(l.requested_at, tz)}</li>
              {l.decided_at && <li>{l.status === "rejected" ? "Rejected" : "Approved"} by {l.decided_by_name}, {fmtDateTime(l.decided_at, tz)}</li>}
              {l.cancelled_at && <li>Cancelled {fmtDateTime(l.cancelled_at, tz)}</li>}
              {l.closed_at && <li>Closed {fmtDateTime(l.closed_at, tz)}</li>}
              <li>Charged {RATE_BASES[l.rate_basis].toLowerCase()}
                {l.rate_basis === "per_day" ? "; a part day counts as a day." : l.rate_basis === "per_month" ? "; a month is 30 days and a part month counts as a month." : "."}</li>
            </ul>
            <Link href={`/fleet/vehicles/${l.vehicle_id}`} className="mt-2 inline-block text-xs font-bold text-ocean underline">Open the vehicle</Link>
          </Card>
        </aside>
      </div>
    </>
  );
}
