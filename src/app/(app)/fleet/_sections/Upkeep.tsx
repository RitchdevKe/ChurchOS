import Link from "next/link";
import { can } from "@/lib/rbac/authz";
import { loadVehicles } from "@/lib/fleet/queries";
import { kes } from "@/lib/fleet/catalog";
import { latestCompliance, listCompliance, listDrivers, listFuel, listServices, listTrips, odometers } from "@/lib/fleet/ops-queries";
import {
  COMPLIANCE_KINDS, DUE_STATE, EXPIRY_STATE, PAYMENT_METHODS, REQUIRED_COMPLIANCE, SERVICE_KINDS, consumption, expiryState, isoToLocal, serviceDue,
} from "@/lib/fleet/ops";
import { PartySelect } from "@/components/PartySelect";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, fmtDate, fmtDateTime } from "@/components/ui";
import { recordCompliance, recordFuel, recordService, setSchedule, voidRecord } from "../ops-actions";
import { ctxTx } from "./Fleet";
import { Select, opts } from "./fields";
import { VoidControl } from "./Logistics";

const VehLink = ({ id, reg }: { id: string; reg: string }) =>
  <Link href={`/fleet/vehicles/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{reg}</Link>;
const n = (v: number | null | undefined, unit = "km") => (v == null ? "-" : `${v.toLocaleString("en-KE")} ${unit}`);

/** Vehicles in scope (not disposed) and those where the user may record `permission` today. */
async function scopeVehicles(run: Awaited<ReturnType<typeof ctxTx>>["run"], ctx: Awaited<ReturnType<typeof ctxTx>>["ctx"], today: string, permission: string) {
  return run(async (tx) => {
    const all = (await loadVehicles(tx, ctx.principal, today, { permission: "fleet.upkeep.view" })).filter((v) => !["disposed", "written_off"].includes(v.status));
    const writable = all.filter((v) => v.custodian_unit_id && can(ctx.principal, permission, { orgUnitId: v.custodian_unit_id }));
    return { all, writable };
  });
}

// ---------------------------------------------------------------------------
export async function FuelSection() {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.upkeep.view")) return <NoAccess />;
  const tz = ctx.tenant.timezone;
  const { all, writable } = await scopeVehicles(run, ctx, today, "fleet.fuel.create");
  const since = new Date(Date.parse(today) - 180 * 86400_000).toISOString().slice(0, 10);
  const { fuel, odo, trips, drivers } = await run(async (tx) => ({
    fuel: await listFuel(tx, p, { from: since }),
    odo: await odometers(tx, all.map((v) => v.id)),
    trips: writable.length ? await listTrips(tx, p, { status: ["in_progress", "completed"], from: new Date(Date.parse(today) - 14 * 86400_000).toISOString().slice(0, 10) }) : [],
    drivers: writable.length ? (await listDrivers(tx, p)).filter((d) => d.status === "active") : [],
  }));
  const live = fuel.filter((f) => !f.voided_at);
  const monthStart = `${today.slice(0, 8)}01`;
  const month = live.filter((f) => isoToLocal(f.filled_at, tz).slice(0, 10) >= monthStart);
  const perVehicle = all.map((v) => {
    const fills = live.filter((f) => f.vehicle_id === v.id);
    const c = consumption(fills.map((f) => ({ id: f.id, at: f.filled_at, odometer: f.odometer, litres: Number(f.litres), fullTank: f.full_tank })));
    const spend = fills.reduce((a, f) => a + BigInt(f.amount_minor), 0n);
    return { v, c, fills: fills.length, litres: fills.reduce((a, f) => a + Number(f.litres), 0), spend,
      perKm: c.distance > 0 ? Number(spend) / 100 / c.distance : null };
  });
  const flags = new Map(perVehicle.flatMap((r) => [...r.c.perFill.entries()].map(([id, kmpl]) => [id, { kmpl, unusual: r.c.unusual.has(id) }])));
  const now = isoToLocal(new Date(), tz);

  return (
    <div className="space-y-5">
      <SectionIntro text="Record every fill from the receipt. Consumption is worked out between full-tank fills; a fill far off the vehicle's usual figure is flagged for a look (possible leak, siphoning or a mistyped reading). The price per litre and the odometer are checked as you enter them. Paying a station account goes through Expenditure." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Fuel this month" value={kes(month.reduce((a, f) => a + BigInt(f.amount_minor), 0n)).replace("KES ", "")} hint="KES" />
        <Stat label="Litres this month" value={month.reduce((a, f) => a + Number(f.litres), 0).toLocaleString("en-KE", { maximumFractionDigits: 1 })} />
        <Stat label="Fills flagged (6 months)" value={perVehicle.reduce((a, r) => a + r.c.unusual.size, 0)} hint="More than 25% off the usual km per litre" />
        <Stat label="Vehicles" value={all.length} />
      </div>
      <Card title="Consumption by vehicle (last 6 months)">
        <Table head={["Vehicle", "Odometer now", "Fills", "Litres", "Spend", "Average", "Cost per km", "Flagged"]} empty="No vehicles in your scope.">
          {perVehicle.map(({ v, c, fills, litres, spend, perKm }) => (
            <tr key={v.id}>
              <Td><VehLink id={v.id} reg={v.registration_no} /><div className="text-xs text-ink/60">{v.make} {v.model} · {v.fuel_type ?? ""}</div></Td>
              <Td className="tabular-nums">{n(odo.get(v.id)?.reading)}</Td>
              <Td className="tabular-nums">{fills}</Td>
              <Td className="tabular-nums">{litres.toLocaleString("en-KE", { maximumFractionDigits: 1 })}</Td>
              <Td className="tabular-nums">{kes(spend)}</Td>
              <Td className="tabular-nums font-semibold">{c.average ? `${c.average} km/L` : "-"}</Td>
              <Td className="tabular-nums">{perKm ? `KES ${perKm.toFixed(2)}` : "-"}</Td>
              <Td>{c.unusual.size ? <Badge tone="amber">{c.unusual.size}</Badge> : "-"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {writable.length > 0 && (
        <Card title="Record fuel">
          <ActionForm action={recordFuel} submitLabel="Record fuel" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Select label="Vehicle" name="vehicleId" id="fu-vehicle" required placeholder="Choose..."
              options={writable.map((v) => ({ value: v.id, label: `${v.registration_no} · ${v.make} ${v.model}${odo.get(v.id) ? ` (last ${odo.get(v.id)!.reading.toLocaleString("en-KE")} km)` : ""}` }))} />
            <Field label="Filled at" name="filledAt" id="fu-at" type="datetime-local" required defaultValue={now} max={now} />
            <Field label="Litres" name="litres" id="fu-litres" required inputMode="decimal" />
            <Field label="Amount paid (KES)" name="amount" id="fu-amount" required inputMode="decimal" />
            <Field label="Odometer (km)" name="odometer" id="fu-odo" required inputMode="numeric" />
            <PartySelect use="fuel_entries" label="Station" name="station" id="fu-station" required />
            <Select label="Paid by" name="paymentMethod" id="fu-pay" options={opts(PAYMENT_METHODS)} defaultValue="mpesa" />
            <Field label="Receipt / M-Pesa reference" name="receiptRef" id="fu-ref" />
            <Select label="Trip (optional)" name="tripId" id="fu-trip" placeholder="Not for a trip"
              options={trips.map((t) => ({ value: t.id, label: `${t.number} · ${t.registration_no} · ${t.destination}` }))} />
            <Select label="Driver (optional)" name="driverId" id="fu-driver" placeholder="Not recorded" options={drivers.map((d) => ({ value: d.id, label: d.name }))} />
            <div className="flex items-end"><label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" name="fullTank" defaultChecked /> Filled to full</label></div>
            <Field label="Notes" name="notes" id="fu-notes" />
          </ActionForm>
        </Card>
      )}
      <Card title="Fuel log">
        <Table head={["When", "Vehicle", "Litres", "Amount", "KES/L", "Odometer", "km/L", "Station / reference", "Recorded by", ""]} empty="No fuel recorded yet.">
          {fuel.slice(0, 150).map((f) => {
            const fl = flags.get(f.id);
            return (
              <tr key={f.id} className={f.voided_at ? "text-ink/40 line-through" : ""}>
                <Td>{fmtDateTime(f.filled_at, tz)}{f.trip_number && <div className="text-xs text-ink/60">Trip {f.trip_number}</div>}</Td>
                <Td className="font-semibold">{f.registration_no}<div className="text-xs font-normal text-ink/60">{f.unit}</div></Td>
                <Td className="tabular-nums">{Number(f.litres).toLocaleString("en-KE")}{!f.full_tank && <div className="text-xs text-ink/60">part fill</div>}</Td>
                <Td className="tabular-nums">{kes(f.amount_minor)}</Td>
                <Td className="tabular-nums">{(Number(f.amount_minor) / 100 / Number(f.litres)).toFixed(2)}</Td>
                <Td className="tabular-nums">{n(f.odometer)}</Td>
                <Td className="tabular-nums">{fl ? <>{fl.kmpl}{fl.unusual && <> <Badge tone="amber">Check</Badge></>}</> : "-"}</Td>
                <Td className="text-xs">{f.station}<div className="font-mono text-ink/60">{PAYMENT_METHODS[f.payment_method]} {f.receipt_ref ?? ""}</div></Td>
                <Td className="text-xs">{f.by}</Td>
                <Td className="no-underline">{f.voided_at ? <span className="text-xs">Void: {f.void_reason}</span>
                  : can(p, "fleet.fuel.create", { orgUnitId: f.org_unit_id }) && <VoidControl action={voidRecord.bind(null, "fuel", f.id)} />}</Td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function ServicingSection() {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.upkeep.view")) return <NoAccess />;
  const { all, writable } = await scopeVehicles(run, ctx, today, "fleet.service.create");
  const { services, odo, schedule } = await run(async (tx) => ({
    services: await listServices(tx, p),
    odo: await odometers(tx, all.map((v) => v.id)),
    schedule: new Map((await tx<{ id: string; km: number | null; months: number | null; tank: string | null }[]>`
      SELECT id, service_interval_km AS km, service_interval_months AS months, tank_litres::text AS tank FROM vehicles
       WHERE id = ANY(${all.map((v) => v.id)}::uuid[])`).map((r) => [r.id, r])),
  }));
  const live = services.filter((s) => !s.voided_at);
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const rows = all.map((v) => {
    const last = live.find((s) => s.vehicle_id === v.id && s.kind === "routine_service");
    const sch = schedule.get(v.id);
    const due = serviceDue({ today, odometer: odo.get(v.id)?.reading ?? null, intervalKm: sch?.km ?? null, intervalMonths: sch?.months ?? null,
      last: last ? { date: last.service_date, odometer: last.odometer, nextDueDate: last.next_due_date, nextDueKm: last.next_due_km } : null });
    const cost = live.filter((s) => s.vehicle_id === v.id && s.service_date >= yearStart).reduce((a, s) => a + BigInt(s.cost_minor), 0n);
    return { v, last, sch, due, cost };
  });
  return (
    <div className="space-y-5">
      <SectionIntro text="Set each vehicle's service interval (from its handbook) and record every service and repair. The next service is due at the reading or date written on the last service, or else the last service plus the interval, whichever comes first. Paying the garage goes through Expenditure." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Overdue" value={rows.filter((r) => r.due.state === "overdue").length} />
        <Stat label="Due within 1,000 km or 30 days" value={rows.filter((r) => r.due.state === "soon").length} />
        <Stat label="No schedule or no service yet" value={rows.filter((r) => r.due.state === "unknown").length} />
        <Stat label={`Spent in ${today.slice(0, 4)}`} value={kes(rows.reduce((a, r) => a + r.cost, 0n)).replace("KES ", "")} hint="KES, all service and repair" />
      </div>
      <Card title="What is due">
        <Table head={["Vehicle", "Odometer now", "Last service", "Interval", "Next due", "Status", "This year", ""]} empty="No vehicles in your scope.">
          {rows.map(({ v, last, sch, due, cost }) => (
            <tr key={v.id}>
              <Td><VehLink id={v.id} reg={v.registration_no} /><div className="text-xs text-ink/60">{v.make} {v.model}</div></Td>
              <Td className="tabular-nums">{n(odo.get(v.id)?.reading)}</Td>
              <Td>{last ? <>{fmtDate(last.service_date)}<div className="text-xs text-ink/60">{n(last.odometer)} · {last.garage}</div></> : "-"}</Td>
              <Td className="text-xs">{sch?.km ? n(sch.km) : "-"}{sch?.months ? ` / ${sch.months} months` : ""}</Td>
              <Td className="text-xs">{due.dueKm != null && <div>{n(due.dueKm)}{due.kmLeft != null && <span className="text-ink/60"> ({due.kmLeft >= 0 ? `${due.kmLeft.toLocaleString("en-KE")} to go` : `${(-due.kmLeft).toLocaleString("en-KE")} over`})</span>}</div>}
                {due.dueDate && <div>{fmtDate(due.dueDate)}{due.daysLeft != null && <span className="text-ink/60"> ({due.daysLeft >= 0 ? `${due.daysLeft} days` : `${-due.daysLeft} days late`})</span>}</div>}</Td>
              <Td><Badge tone={DUE_STATE[due.state].tone}>{DUE_STATE[due.state].label}</Badge></Td>
              <Td className="tabular-nums">{kes(cost)}</Td>
              <Td>
                {writable.some((w) => w.id === v.id) && (
                  <details className="text-xs">
                    <summary className="cursor-pointer font-bold text-ocean">Schedule</summary>
                    <ActionForm action={setSchedule.bind(null, v.id)} submitLabel="Save" resetOnSuccess={false} className="mt-2 grid min-w-56 gap-2">
                      <Field label="Every (km)" name="intervalKm" id={`si-km-${v.id}`} defaultValue={sch?.km ?? ""} inputMode="numeric" />
                      <Field label="Or every (months)" name="intervalMonths" id={`si-m-${v.id}`} defaultValue={sch?.months ?? ""} inputMode="numeric" />
                      <Field label="Tank (litres)" name="tankLitres" id={`si-t-${v.id}`} defaultValue={sch?.tank ?? ""} inputMode="decimal" />
                    </ActionForm>
                  </details>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {writable.length > 0 && (
        <Card title="Record a service or repair">
          <ActionForm action={recordService} submitLabel="Record" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Select label="Vehicle" name="vehicleId" id="sv-vehicle" required placeholder="Choose..."
              options={writable.map((v) => ({ value: v.id, label: `${v.registration_no} · ${v.make} ${v.model}${odo.get(v.id) ? ` (last ${odo.get(v.id)!.reading.toLocaleString("en-KE")} km)` : ""}` }))} />
            <Field label="Date" name="serviceDate" id="sv-date" type="date" required defaultValue={today} max={today} />
            <Field label="Odometer (km)" name="odometer" id="sv-odo" required inputMode="numeric" />
            <Select label="Kind" name="kind" id="sv-kind" options={opts(SERVICE_KINDS)} defaultValue="routine_service" />
            <PartySelect use="service_records" label="Garage" name="garage" id="sv-garage" required />
            <Field label="Cost (KES)" name="cost" id="sv-cost" inputMode="decimal" />
            <Field label="Invoice reference" name="invoiceRef" id="sv-inv" />
            <Field label="Work done" name="description" id="sv-desc" required className="md:col-span-2 xl:col-span-1" />
            <Field label="Next service at (km)" name="nextDueKm" id="sv-nkm" inputMode="numeric" hint="Blank: use the vehicle's interval" />
            <Field label="Next service by (date)" name="nextDueDate" id="sv-ndate" type="date" />
          </ActionForm>
        </Card>
      )}
      <Card title="Service history">
        <Table head={["Date", "Vehicle", "Kind", "Odometer", "Garage", "Work done", "Cost", "Next due", "Recorded by", ""]} empty="No services recorded yet.">
          {services.slice(0, 150).map((s) => (
            <tr key={s.id} className={s.voided_at ? "text-ink/40 line-through" : ""}>
              <Td>{fmtDate(s.service_date)}</Td>
              <Td className="font-semibold">{s.registration_no}</Td>
              <Td>{SERVICE_KINDS[s.kind]}</Td>
              <Td className="tabular-nums">{n(s.odometer)}</Td>
              <Td>{s.garage}{s.invoice_ref && <div className="font-mono text-xs text-ink/60">{s.invoice_ref}</div>}</Td>
              <Td className="max-w-xs text-xs">{s.description}</Td>
              <Td className="tabular-nums">{kes(s.cost_minor)}</Td>
              <Td className="text-xs">{s.next_due_km ? n(s.next_due_km) : ""}{s.next_due_date ? <div>{fmtDate(s.next_due_date)}</div> : ""}</Td>
              <Td className="text-xs">{s.by}</Td>
              <Td className="no-underline">{s.voided_at ? <span className="text-xs">Void: {s.void_reason}</span>
                : can(p, "fleet.service.create", { orgUnitId: s.org_unit_id }) && <VoidControl action={voidRecord.bind(null, "service", s.id)} />}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function InspectionSection() {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.upkeep.view")) return <NoAccess />;
  const { all, writable } = await scopeVehicles(run, ctx, today, "fleet.compliance.create");
  const docs = await run((tx) => listCompliance(tx, all.map((v) => v.id)));
  const latest = latestCompliance(docs);
  const rows = all.map((v) => {
    const required = REQUIRED_COMPLIANCE[v.usage_class] ?? [];
    const kinds = [...new Set([...required, ...[...latest.values()].filter((d) => d.vehicle_id === v.id).map((d) => d.kind)])];
    const items = kinds.map((k) => ({ kind: k, required: required.includes(k), doc: latest.get(`${v.id}|${k}`) ?? null }))
      .map((i) => ({ ...i, state: expiryState(today, i.doc?.expires_on) }));
    const problems = items.filter((i) => i.required && i.state !== "valid").length;
    return { v, items, problems };
  });
  const allItems = rows.flatMap((r) => r.items);
  return (
    <div className="space-y-5">
      <SectionIntro text="Inspection certificates, speed governor certificates and permits, with their expiry. A commercial vehicle cannot be approved for a trip without a valid NTSA inspection; a PSV also needs its speed governor certificate and PSV licence. A renewal is a new record; the old one stays as history." />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Required documents missing or expired" value={allItems.filter((i) => i.required && ["missing", "expired"].includes(i.state)).length} />
        <Stat label="Expiring in 30 days" value={allItems.filter((i) => i.state === "expiring").length} />
        <Stat label="Vehicles that need nothing" value={rows.filter((r) => r.items.length === 0).length} hint="Private vehicles with no permits recorded" />
      </div>
      <Card title="By vehicle">
        <Table head={["Vehicle", "Usage", "Documents", "Needs action"]} empty="No vehicles in your scope.">
          {rows.map(({ v, items, problems }) => (
            <tr key={v.id}>
              <Td><VehLink id={v.id} reg={v.registration_no} /><div className="text-xs text-ink/60">{v.make} {v.model}</div></Td>
              <Td className="capitalize">{v.usage_class}</Td>
              <Td>
                {items.length === 0 ? <span className="text-xs text-ink/60">None required</span> : (
                  <ul className="space-y-1 text-xs">
                    {items.map((i) => (
                      <li key={i.kind} className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{COMPLIANCE_KINDS[i.kind]}{i.required ? " (required)" : ""}</span>
                        <Badge tone={EXPIRY_STATE[i.state].tone}>{EXPIRY_STATE[i.state].label}</Badge>
                        {i.doc && <span className="text-ink/60">{i.doc.reference} · to {fmtDate(i.doc.expires_on)}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </Td>
              <Td>{problems ? <Badge tone="amber">{problems}</Badge> : "-"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {writable.length > 0 && (
        <Card title="Record a certificate or permit">
          <ActionForm action={recordCompliance} submitLabel="Record" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Select label="Vehicle" name="vehicleId" id="cp-vehicle" required placeholder="Choose..."
              options={writable.map((v) => ({ value: v.id, label: `${v.registration_no} · ${v.make} ${v.model}` }))} />
            <Select label="Document" name="kind" id="cp-kind" options={opts(COMPLIANCE_KINDS)} defaultValue="ntsa_inspection" />
            <Field label="Certificate / permit number" name="reference" id="cp-ref" required />
            <Field label="Issued by" name="issuer" id="cp-issuer" placeholder="e.g. NTSA Murang'a inspection centre" />
            <Field label="Issued" name="issuedOn" id="cp-issued" type="date" required max={today} />
            <Field label="Expires" name="expiresOn" id="cp-expires" type="date" required />
            <Field label="Notes" name="notes" id="cp-notes" className="md:col-span-2" />
          </ActionForm>
        </Card>
      )}
      <Card title="History">
        <Table head={["Vehicle", "Document", "Number", "Issued", "Expires", "Recorded by", ""]} empty="Nothing recorded yet.">
          {docs.map((d) => {
            const v = all.find((x) => x.id === d.vehicle_id);
            return (
              <tr key={d.id} className={d.voided_at ? "text-ink/40 line-through" : ""}>
                <Td className="font-semibold">{d.registration_no}</Td><Td>{COMPLIANCE_KINDS[d.kind]}</Td>
                <Td className="font-mono text-xs">{d.reference}{d.issuer && <div className="font-sans text-ink/60">{d.issuer}</div>}</Td>
                <Td>{fmtDate(d.issued_on)}</Td><Td>{fmtDate(d.expires_on)}</Td><Td className="text-xs">{d.by}</Td>
                <Td className="no-underline">{d.voided_at ? <span className="text-xs">Void: {d.void_reason}</span>
                  : v?.custodian_unit_id && can(p, "fleet.compliance.create", { orgUnitId: v.custodian_unit_id }) && <VoidControl action={voidRecord.bind(null, "compliance", d.id)} />}</Td>
              </tr>
            );
          })}
        </Table>
        <p className="mt-2 text-xs text-ink/60">Which documents each usage class needs is a demo setting to confirm with NTSA and the Diocese.</p>
      </Card>
    </div>
  );
}
