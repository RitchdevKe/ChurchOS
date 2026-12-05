import Link from "next/link";
import { can, scopeFor } from "@/lib/rbac/authz";
import { custodyUnits, personsList } from "@/lib/fleet/queries";
import { leasableVehicles, listAssociations, listLeases, type LeaseRow } from "@/lib/fleet/lease-queries";
import {
  ASSOCIATION_KINDS, ASSOCIATION_SHORT, ASSOCIATION_STATUS, DIRECTIONS, LEASE_STATUS, LESSEE_KINDS, RATE_BASES, partyLabel,
} from "@/lib/fleet/leasing";
import { isoToLocal } from "@/lib/fleet/ops";
import { kes } from "@/lib/fleet/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { registerAssociation, requestLease, updateAssociation } from "../lease-actions";
import { ctxTx } from "./Fleet";
import { Select, opts } from "./fields";

export const LeaseLink = ({ id, number }: { id: string; number: string }) =>
  <Link href={`/fleet/leases/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{number}</Link>;
export const lessor = (l: LeaseRow) => partyLabel(l.lessor_kind, { unit: l.lessor_unit, association: l.lessor_association });
export const lessee = (l: LeaseRow) => partyLabel(l.lessee_kind, { unit: l.lessee_unit, association: l.lessee_association, external: l.lessee_name });
export const rateText = (l: { rate_basis: string; rate_minor: string }) =>
  l.rate_basis === "free" ? "Free" : l.rate_basis === "fixed" ? `${kes(l.rate_minor)} fixed` : `${kes(l.rate_minor)} ${RATE_BASES[l.rate_basis].toLowerCase()}`;
const balance = (l: LeaseRow) => BigInt(l.amount_due_minor) - BigInt(l.received_minor);

// ---------------------------------------------------------------------------
export async function AssociationsSection() {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "registration.association.view")) return <NoAccess />;
  const canCreate = can(p, "registration.association.create");
  const { associations, vehicles, units, persons } = await run(async (tx) => ({
    associations: await listAssociations(tx, p, today),
    vehicles: can(p, "fleet.lease.view") ? (await leasableVehicles(tx, p, today, "fleet.lease.view")).filter((v) => v.holder_kind === "association") : [],
    units: canCreate ? await custodyUnits(tx) : [],
    persons: canCreate ? await personsList(tx) : [],
  }));
  const scope = scopeFor(p, "registration.association.create");
  const homeUnits = units.filter((u) => ["diocese", "parish"].includes(u.kind) && (scope === "all" || scope.has(u.id)));
  const active = associations.filter((a) => a.status === "active");

  return (
    <div className="space-y-5">
      <SectionIntro text="Diocesan and parish associations (CMA, CWA, PMC, YASA, Catholic Youth) that hold vehicles. The Financial Administrator oversees every vehicle an association holds: it stays on the diocesan register, insured and inspected like any other, and the association is recorded as its custodian. To place a vehicle with an association, open the vehicle and change its custodian." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Active associations" value={active.length} hint={`${active.filter((a) => a.level === "diocesan").length} diocesan, ${active.filter((a) => a.level === "parish").length} parish`} />
        <Stat label="Vehicles held by associations" value={vehicles.length} />
        <Stat label="Associations with open leases" value={associations.filter((a) => a.open_leases > 0).length} />
        <Stat label="Dormant or dissolved" value={associations.length - active.length} />
      </div>
      <Card title="Associations">
        <Table head={["Association", "Kind", "Belongs to", "Chair / treasurer", "Vehicles", "Open leases", "Status"]} empty="No associations registered yet.">
          {associations.map((a) => (
            <tr key={a.id}>
              <Td><span className="font-bold">{a.name}</span><div className="text-xs text-ink/60">{a.code}{a.phone ? ` · ${a.phone}` : ""}</div></Td>
              <Td>{ASSOCIATION_SHORT[a.kind]}</Td>
              <Td>{a.unit}<div className="text-xs text-ink/60">{a.level === "diocesan" ? "Diocesan" : "Parish"}</div></Td>
              <Td>{a.chair ?? "-"}<div className="text-xs text-ink/60">{a.treasurer ?? ""}</div></Td>
              <Td className="tabular-nums">{a.vehicles}</Td>
              <Td className="tabular-nums">{a.open_leases}</Td>
              <Td>
                <Badge tone={ASSOCIATION_STATUS[a.status].tone}>{ASSOCIATION_STATUS[a.status].label}</Badge>
                {a.status_note && <div className="mt-1 text-xs text-ink/60">{a.status_note}</div>}
                {canCreate && a.status !== "dissolved" && can(p, "registration.association.create", { orgUnitId: a.org_unit_id }) && (
                  <details className="mt-1 text-xs">
                    <summary className="cursor-pointer font-bold text-ink/60 hover:text-ocean">Edit</summary>
                    <ActionForm action={updateAssociation.bind(null, a.id)} submitLabel="Save" className="mt-2 flex min-w-64 flex-col gap-2">
                      <Field label="Name" name="name" id={`as-n-${a.id}`} defaultValue={a.name} required />
                      <Select label="Chair" name="chairPersonId" id={`as-c-${a.id}`} defaultValue={a.chair_person_id} placeholder="None"
                        options={persons.map((x) => ({ value: x.id, label: x.name }))} />
                      <Select label="Treasurer" name="treasurerPersonId" id={`as-t-${a.id}`} defaultValue={a.treasurer_person_id} placeholder="None"
                        options={persons.map((x) => ({ value: x.id, label: x.name }))} />
                      <Field label="Phone" name="phone" id={`as-p-${a.id}`} defaultValue={a.phone ?? ""} />
                      <Select label="Status" name="status" id={`as-s-${a.id}`} defaultValue={a.status}
                        options={Object.entries(ASSOCIATION_STATUS).map(([value, s]) => ({ value, label: s.label }))} />
                      <Field label="Status note" name="statusNote" id={`as-sn-${a.id}`} defaultValue={a.status_note ?? ""} hint="Required unless active." />
                    </ActionForm>
                  </details>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title="Vehicles held by associations">
        <Table head={["Vehicle", "Association", "Answers to", "Usage"]} empty="No association holds a vehicle today.">
          {vehicles.map((v) => (
            <tr key={v.id}>
              <Td><Link href={`/fleet/vehicles/${v.id}`} className="font-black text-ocean hover:underline">{v.registration_no}</Link>
                <div className="text-xs text-ink/60">{v.make} {v.model}</div></Td>
              <Td className="font-semibold">{v.association}</Td><Td>{v.unit}</Td><Td>{v.usage_class.replace("_", " ")}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canCreate && (
        <Card title="Register an association">
          <ActionForm action={registerAssociation} submitLabel="Register association" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Field label="Code" name="code" id="ra-code" required placeholder="e.g. CWA-DIO or CMA-STJ" maxLength={20} />
            <Field label="Name" name="name" id="ra-name" required placeholder="e.g. Diocesan CWA" />
            <Select label="Kind" name="kind" id="ra-kind" required placeholder="Choose..." options={opts(ASSOCIATION_KINDS)} />
            <Select label="Belongs to" name="orgUnitId" id="ra-unit" required placeholder="Choose..." hint="The Diocese for a diocesan association, or its parish."
              options={homeUnits.map((u) => ({ value: u.id, label: u.name }))} />
            <Select label="Chair" name="chairPersonId" id="ra-chair" placeholder="Not recorded" options={persons.map((x) => ({ value: x.id, label: x.name }))}
              hint="Only registered persons are listed." />
            <Select label="Treasurer" name="treasurerPersonId" id="ra-treas" placeholder="Not recorded" options={persons.map((x) => ({ value: x.id, label: x.name }))} />
            <Field label="Phone" name="phone" id="ra-phone" placeholder="+254 7..." />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function LeasesSection() {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.lease.view")) return <NoAccess />;
  const tz = ctx.tenant.timezone;
  const canRequest = can(p, "fleet.lease.create");
  const { open, recent, vehicles, units } = await run(async (tx) => ({
    open: await listLeases(tx, p, { status: ["requested", "approved", "active", "returned"] }),
    recent: await listLeases(tx, p, { status: ["closed", "rejected", "cancelled"], limit: 20 }),
    vehicles: canRequest ? await leasableVehicles(tx, p, today) : [],
    units: canRequest ? await custodyUnits(tx) : [],
  }));
  // Lessee associations are not limited to the requester's scope: a parish vehicle may go to a diocesan association.
  const allAssociations = canRequest ? await run((tx) => tx<{ id: string; name: string; unit: string }[]>`
    SELECT a.id, a.name, o.name AS unit FROM associations a JOIN org_units o ON o.id = a.org_unit_id WHERE a.status = 'active' ORDER BY a.name`) : [];
  const toDecide = open.filter((l) => l.status === "requested" && l.requested_by !== ctx.user.id && can(p, "fleet.lease.approve", { orgUnitId: l.org_unit_id }));
  const tomorrow = isoToLocal(new Date(Date.now() + 86400_000), tz).slice(0, 10);

  return (
    <div className="space-y-5">
      <SectionIntro text="Leasing goes both ways: the Diocese or a parish leases a vehicle to an association, and an association hires out a vehicle it holds (to another association, a parish or an outside party). Every lease is approved by someone other than the requester (the Financial Administrator for diocesan vehicles, the parish priest for parish ones), is checked against insurance and trip bookings, and records the odometer at handover and return so the charge is computed, not typed." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Awaiting approval" value={open.filter((l) => l.status === "requested").length} hint={toDecide.length ? `${toDecide.length} for you to decide` : undefined} />
        <Stat label="With the lessee" value={open.filter((l) => l.status === "active").length} />
        <Stat label="Returned, money due" value={open.filter((l) => l.status === "returned").length} />
        <Stat label="Vehicles you can lease" value={vehicles.length} />
      </div>
      <Card title="Open leases">
        <Table head={["Lease", "Vehicle", "From", "To", "Period", "Rate", "Status"]} empty="No open leases.">
          {open.map((l) => (
            <tr key={l.id}>
              <Td><LeaseLink id={l.id} number={l.number} /><div className="text-xs text-ink/60">{DIRECTIONS[l.direction]}</div></Td>
              <Td className="font-semibold">{l.registration_no}<div className="text-xs font-normal text-ink/60">{l.make} {l.model}</div></Td>
              <Td>{lessor(l)}</Td>
              <Td>{lessee(l)}<div className="max-w-xs text-xs text-ink/60">{l.purpose}</div></Td>
              <Td className="text-xs">{fmtDateTime(l.start_at, tz)}<br />{fmtDateTime(l.end_at, tz)}</Td>
              <Td className="text-xs">{rateText(l)}</Td>
              <Td><Badge tone={LEASE_STATUS[l.status].tone}>{LEASE_STATUS[l.status].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canRequest && (
        <Card title="Request a lease">
          {vehicles.length === 0 ? <p className="text-sm text-ink/70">No vehicle in use is held by a unit or association you can lease for.</p> : (
            <ActionForm action={requestLease} submitLabel="Request lease" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <Select label="Vehicle" name="vehicleId" required placeholder="Choose..." id="ls-vehicle" className="md:col-span-2"
                hint="A vehicle held by an association is hired out by it; one held by the Diocese or a parish is leased to an association."
                options={vehicles.map((v) => ({ value: v.id, label: `${v.registration_no} · ${v.make} ${v.model} (held by ${v.association ?? v.unit})` }))} />
              <Select label="Taken by" name="lesseeKind" id="ls-kind" required defaultValue="association" options={opts(LESSEE_KINDS)}
                hint="Then fill the matching field below." />
              <Select label="Association taking it" name="lesseeAssociationId" id="ls-assoc" placeholder="Choose..."
                options={allAssociations.map((a) => ({ value: a.id, label: `${a.name} (${a.unit})` }))} />
              <Select label="Parish or office taking it" name="lesseeOrgUnitId" id="ls-unit" placeholder="Only when hired out to a unit"
                options={units.map((u) => ({ value: u.id, label: u.name }))} />
              <Field label="Outside party's name" name="lesseeName" id="ls-ext" placeholder="Only for an outside party" maxLength={160} />
              <Field label="Outside party's phone" name="lesseePhone" id="ls-extph" placeholder="+254 7..." />
              <Field label="Purpose" name="purpose" id="ls-purpose" required placeholder="e.g. CWA diocesan pilgrimage to Subukia" />
              <Field label="Starts" name="startAt" id="ls-start" type="datetime-local" required defaultValue={`${tomorrow}T07:00`} />
              <Field label="Ends" name="endAt" id="ls-end" type="datetime-local" required defaultValue={`${tomorrow}T19:00`} />
              <Select label="Charged" name="rateBasis" id="ls-basis" required defaultValue="per_day" options={opts(RATE_BASES)}
                hint="A part day counts as a day; a month is 30 days." />
              <Field label="Rate (KES)" name="rate" id="ls-rate" inputMode="decimal" placeholder="e.g. 8,000" hint="Leave empty if free of charge." />
              <Field label="Deposit (KES)" name="deposit" id="ls-deposit" inputMode="decimal" placeholder="0" />
              <Select label="Fuel paid by" name="fuelBy" id="ls-fuel" defaultValue="lessee" options={[{ value: "lessee", label: "The lessee" }, { value: "lessor", label: "The lessor" }]} />
              <label className="flex items-center gap-2 self-end pb-2 text-sm font-semibold">
                <input type="checkbox" name="driverProvided" className="h-4 w-4" /> Driver provided with the vehicle
              </label>
            </ActionForm>
          )}
        </Card>
      )}
      <Card title="Recently finished">
        <Table head={["Lease", "Vehicle", "From → to", "Started", "Amount", "Status"]} empty="Nothing yet.">
          {recent.map((l) => (
            <tr key={l.id}>
              <Td><LeaseLink id={l.id} number={l.number} /></Td><Td>{l.registration_no}</Td>
              <Td>{lessor(l)} → {lessee(l)}</Td><Td>{fmtDate(l.start_at, tz)}</Td>
              <Td className="tabular-nums">{l.status === "closed" ? kes(l.amount_due_minor) : "-"}</Td>
              <Td><Badge tone={LEASE_STATUS[l.status].tone}>{LEASE_STATUS[l.status].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function LeaseMoneySection({ from, to }: { from?: string; to?: string }) {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.lease.view")) return <NoAccess />;
  const tz = ctx.tenant.timezone;
  const start = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : `${today.slice(0, 4)}-01-01`;
  const end = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : today;
  const leases = await run((tx) => listLeases(tx, p, { status: ["approved", "active", "returned", "closed"], limit: 1000 }));
  const owing = leases.filter((l) => l.status === "returned" && balance(l) !== 0n);
  const held = leases.filter((l) => ["approved", "active"].includes(l.status) && BigInt(l.received_minor) > 0n);
  const closed = leases.filter((l) => l.status === "closed" && l.closed_at && isoToLocal(l.closed_at, tz).slice(0, 10) >= start
    && isoToLocal(l.closed_at, tz).slice(0, 10) <= end);
  // Income by the party that earned it (the lessor), so each association's and unit's takings are visible.
  const byLessor = new Map<string, { name: string; leases: number; amount: bigint }>();
  for (const l of closed) {
    const k = l.lessor_association_id ?? `u:${l.lessor_unit}`;
    const r = byLessor.get(k) ?? { name: lessor(l), leases: 0, amount: 0n };
    r.leases++; r.amount += BigInt(l.amount_due_minor);
    byLessor.set(k, r);
  }
  const unposted = leases.filter((l) => l.status === "closed" && !l.journal_id && BigInt(l.amount_due_minor) > 0n);
  const totalOwed = owing.reduce((a, l) => a + balance(l), 0n);
  const totalClosed = closed.reduce((a, l) => a + BigInt(l.amount_due_minor), 0n);

  return (
    <div className="space-y-5">
      <SectionIntro text="What each lease charges and what has been received against it (deposits, payments and refunds, with M-Pesa codes or slip numbers). A lease closes only when the money received equals the amount due. Once a lease is closed, the accountant posts it to the books of the unit it answers to, using the leasing posting mappings (Accounting > Chart of accounts > Posting mappings)." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Owed on returned leases" value={kes(totalOwed)} hint={`${owing.length} lease(s)`} />
        <Stat label="Deposits held on open leases" value={kes(held.reduce((a, l) => a + BigInt(l.received_minor), 0n))} />
        <Stat label="Settled in the period" value={kes(totalClosed)} hint={`${closed.length} closed lease(s)`} />
        <Stat label="Closed, not yet posted" value={unposted.length} hint={unposted.length ? kes(unposted.reduce((a, l) => a + BigInt(l.amount_due_minor), 0n)) : undefined} />
      </div>
      <Card title="Money due">
        <Table head={["Lease", "Vehicle", "Lessee", "Returned", "Due", "Received", "Balance"]} empty="Nothing owed on returned leases.">
          {owing.map((l) => (
            <tr key={l.id}>
              <Td><LeaseLink id={l.id} number={l.number} /></Td><Td>{l.registration_no}</Td><Td>{lessee(l)}</Td>
              <Td>{fmtDate(l.returned_at, tz)}</Td><Td className="tabular-nums">{kes(l.amount_due_minor)}</Td>
              <Td className="tabular-nums">{kes(l.received_minor)}</Td>
              <Td className={`tabular-nums font-bold ${balance(l) < 0n ? "text-amber-700" : ""}`}>{balance(l) < 0n ? `${kes(-balance(l))} to refund` : kes(balance(l))}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {unposted.length > 0 && (
        <Card title="Closed, not yet posted to the books">
          <Table head={["Lease", "Vehicle", "From → to", "Closed", "Amount"]}>
            {unposted.map((l) => (
              <tr key={l.id}>
                <Td><LeaseLink id={l.id} number={l.number} /></Td><Td>{l.registration_no}</Td><Td>{lessor(l)} → {lessee(l)}</Td>
                <Td>{fmtDate(l.closed_at, tz)}</Td><Td className="tabular-nums font-bold">{kes(l.amount_due_minor)}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      <Card>
        <form className="flex flex-wrap items-end gap-3" method="get">
          <input type="hidden" name="tab" value="money" />
          <div><label className={labelCls} htmlFor="lm-from">Closed from</label><input id="lm-from" type="date" name="from" defaultValue={start} className={inputCls} /></div>
          <div><label className={labelCls} htmlFor="lm-to">To</label><input id="lm-to" type="date" name="to" defaultValue={end} className={inputCls} /></div>
          <button className="rounded-lg border-2 border-ocean px-3 py-2 text-sm font-bold text-ocean">Show</button>
          <span className="ml-auto text-sm text-ink/70">{closed.length} lease(s) · {kes(totalClosed)}</span>
        </form>
      </Card>
      <Card title="Income by lessor">
        <Table head={["Lessor", "Closed leases", "Amount"]} empty="No leases closed in this period.">
          {[...byLessor.values()].sort((a, b) => (b.amount > a.amount ? 1 : -1)).map((r) => (
            <tr key={r.name}><Td className="font-semibold">{r.name}</Td><Td className="tabular-nums">{r.leases}</Td><Td className="tabular-nums">{kes(r.amount)}</Td></tr>
          ))}
        </Table>
      </Card>
      <Card title="Closed leases">
        <Table head={["Lease", "Vehicle", "From → to", "Distance", "Charge", "Extras", "Total", "Journal"]} empty="None in this period.">
          {closed.map((l) => (
            <tr key={l.id}>
              <Td><LeaseLink id={l.id} number={l.number} /><div className="text-xs text-ink/60">{fmtDate(l.closed_at, tz)}</div></Td>
              <Td>{l.registration_no}</Td><Td>{lessor(l)} → {lessee(l)}</Td>
              <Td className="tabular-nums">{l.distance_km == null ? "-" : `${l.distance_km.toLocaleString("en-KE")} km`}</Td>
              <Td className="tabular-nums">{kes(l.charge_minor)}</Td><Td className="tabular-nums">{kes(l.extra_charges_minor)}</Td>
              <Td className="tabular-nums font-bold">{kes(l.amount_due_minor)}</Td>
              <Td className="text-xs">{l.journal_number ?? (BigInt(l.amount_due_minor) > 0n ? <span className="text-amber-700">Not posted</span> : "-")}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
