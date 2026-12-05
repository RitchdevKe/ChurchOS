import Link from "next/link";
import { can, scopeFor } from "@/lib/rbac/authz";
import { loadVehicles, custodyUnits, personsList } from "@/lib/fleet/queries";
import { listDrivers, listTrips, licenceHistory } from "@/lib/fleet/ops-queries";
import { EXPIRY_STATE, LICENCE_CLASSES, TRIP_STATUS, classesFor, expiryState, isoToLocal, licenceCovers } from "@/lib/fleet/ops";
import { ActionForm, type ActionResult } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, btnGhost, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { addLicence, registerDriver, requestTrip, setDriverStatus, voidRecord } from "../ops-actions";
import { ctxTx } from "./Fleet";
import { Select, opts } from "./fields";

export const TripLink = ({ id, number }: { id: string; number: string }) =>
  <Link href={`/fleet/trips/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{number}</Link>;
const km = (n: number | null | undefined) => (n == null ? "-" : `${n.toLocaleString("en-KE")} km`);

/** A small "void with reason" control: the record stays, struck through. */
export function VoidControl({ action, label = "Void" }: { action: (p: ActionResult, f: FormData) => Promise<ActionResult>; label?: string }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-bold text-ink/60 hover:text-ocean">{label}</summary>
      <ActionForm action={action} submitLabel="Void it" className="mt-2 flex min-w-56 flex-col gap-2"
        submitClassName="inline-flex items-center justify-center rounded-lg border-2 border-amber-300 bg-amber-50 px-2 py-1 text-xs font-bold text-amber-900"
        confirm="Void this record? It stays on record, marked void, with your reason.">
        <input name="reason" required minLength={3} maxLength={300} placeholder="Why it is wrong" aria-label="Reason" className={inputCls} />
      </ActionForm>
    </details>
  );
}

// ---------------------------------------------------------------------------
export async function RequestsSection() {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.trip.view")) return <NoAccess />;
  const tz = ctx.tenant.timezone;
  const canRequest = can(p, "fleet.trip.create");
  const { open, recent, vehicles, drivers } = await run(async (tx) => ({
    open: await listTrips(tx, p, { status: ["requested", "approved", "in_progress"] }),
    recent: await listTrips(tx, p, { status: ["completed", "rejected", "cancelled"], limit: 15 }),
    vehicles: canRequest ? (await loadVehicles(tx, p, today, { permission: "fleet.trip.create" })).filter((v) => v.status === "active") : [],
    drivers: canRequest ? (await listDrivers(tx, p)).filter((d) => d.status === "active") : [],
  }));
  const awaiting = open.filter((t) => t.status === "requested");
  const mineToApprove = awaiting.filter((t) => t.requested_by !== ctx.user.id && can(p, "fleet.trip.approve", { orgUnitId: t.org_unit_id }));
  const tomorrow = isoToLocal(new Date(Date.now() + 86400_000), tz).slice(0, 10);

  return (
    <div className="space-y-5">
      <SectionIntro text="Ask for a vehicle for a trip; another authorised person approves it. Approval checks that the driver holds a valid licence of the right class, that the vehicle is insured (and inspected where required) for the whole trip, and that neither the vehicle nor the driver is already booked." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Awaiting approval" value={awaiting.length} hint={mineToApprove.length ? `${mineToApprove.length} for you to decide` : undefined} />
        <Stat label="Approved, not started" value={open.filter((t) => t.status === "approved").length} />
        <Stat label="On the road" value={open.filter((t) => t.status === "in_progress").length} />
        <Stat label="Vehicles you can book" value={vehicles.length} />
      </div>
      <Card title="Open trips">
        <Table head={["Trip", "Vehicle", "Driver", "Where and why", "Out", "Back", "Requested by", "Status"]} empty="No open trips.">
          {open.map((t) => (
            <tr key={t.id}>
              <Td><TripLink id={t.id} number={t.number} /><div className="text-xs text-ink/60">{t.unit}</div></Td>
              <Td className="font-semibold">{t.registration_no}<div className="text-xs font-normal text-ink/60">{t.make} {t.model}</div></Td>
              <Td>{t.driver ?? <span className="text-ink/50">Not assigned</span>}</Td>
              <Td className="max-w-xs">{t.destination}<div className="text-xs text-ink/60">{t.purpose}</div></Td>
              <Td>{fmtDateTime(t.depart_at, tz)}</Td>
              <Td>{fmtDateTime(t.return_at, tz)}</Td>
              <Td>{t.requested_by_name}</Td>
              <Td><Badge tone={TRIP_STATUS[t.status].tone}>{TRIP_STATUS[t.status].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canRequest && (
        <Card title="Request a trip">
          {vehicles.length === 0 ? <p className="text-sm text-ink/70">No vehicle in use is held by a unit you can book for.</p> : (
            <ActionForm action={requestTrip} submitLabel="Request trip" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <Select label="Vehicle" name="vehicleId" required placeholder="Choose..." id="rq-vehicle"
                options={vehicles.map((v) => ({ value: v.id, label: `${v.registration_no} · ${v.make} ${v.model} (${v.custodian_unit})` }))} />
              <Select label="Driver" name="driverId" placeholder="Approver assigns" id="rq-driver" hint="Only drivers with a current licence are listed."
                options={drivers.filter((d) => expiryState(today, d.expires_on) !== "expired" && d.expires_on)
                  .map((d) => ({ value: d.id, label: `${d.name} (${(d.classes ?? []).join(", ")})` }))} />
              <Field label="Departure" name="departAt" id="rq-depart" type="datetime-local" required defaultValue={`${tomorrow}T08:00`} />
              <Field label="Return" name="returnAt" id="rq-return" type="datetime-local" required defaultValue={`${tomorrow}T17:00`} />
              <Field label="Destination" name="destination" id="rq-dest" required placeholder="e.g. Kenol outstation, Thika" />
              <Field label="Purpose" name="purpose" id="rq-purpose" required placeholder="e.g. Sick calls and Mass at Kambi" className="md:col-span-2" />
              <Field label="Passengers" name="passengers" id="rq-pax" inputMode="numeric" defaultValue="0" />
            </ActionForm>
          )}
        </Card>
      )}
      <Card title="Recently closed">
        <Table head={["Trip", "Vehicle", "Destination", "Out", "Distance", "Status"]} empty="Nothing yet.">
          {recent.map((t) => (
            <tr key={t.id}>
              <Td><TripLink id={t.id} number={t.number} /></Td><Td>{t.registration_no}</Td><Td>{t.destination}</Td>
              <Td>{fmtDate(t.depart_at, tz)}</Td><Td className="tabular-nums">{km(t.distance_km)}</Td>
              <Td><Badge tone={TRIP_STATUS[t.status].tone}>{TRIP_STATUS[t.status].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function TripLogSection({ from, to }: { from?: string; to?: string }) {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.trip.view")) return <NoAccess />;
  const tz = ctx.tenant.timezone;
  const start = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : `${today.slice(0, 8)}01`;
  const end = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : today;
  const trips = await run((tx) => listTrips(tx, p, { status: ["in_progress", "completed"], from: start, to: end, limit: 500 }));
  const byVehicle = new Map<string, { reg: string; trips: number; km: number }>();
  for (const t of trips.filter((x) => x.status === "completed")) {
    const r = byVehicle.get(t.vehicle_id) ?? { reg: t.registration_no, trips: 0, km: 0 };
    r.trips++; r.km += t.distance_km ?? 0;
    byVehicle.set(t.vehicle_id, r);
  }
  const total = [...byVehicle.values()].reduce((a, r) => a + r.km, 0);
  return (
    <div className="space-y-5">
      <SectionIntro text="Every trip that has left, with the odometer at departure and return. Readings must agree with fuel and service records in time order, so a mistyped reading is caught when it is entered." />
      <Card>
        <form className="flex flex-wrap items-end gap-3" method="get">
          <input type="hidden" name="tab" value="trips" />
          <div><label className={labelCls} htmlFor="tl-from">From</label><input id="tl-from" type="date" name="from" defaultValue={start} className={inputCls} /></div>
          <div><label className={labelCls} htmlFor="tl-to">To</label><input id="tl-to" type="date" name="to" defaultValue={end} className={inputCls} /></div>
          <button className={btnGhost}>Show</button>
          <span className="ml-auto text-sm text-ink/70">{trips.length} trip(s) · {km(total)} completed</span>
        </form>
      </Card>
      <Card title="By vehicle">
        <Table head={["Vehicle", "Completed trips", "Distance"]} empty="No completed trips in this period.">
          {[...byVehicle.values()].sort((a, b) => b.km - a.km).map((r) => (
            <tr key={r.reg}><Td className="font-semibold">{r.reg}</Td><Td className="tabular-nums">{r.trips}</Td><Td className="tabular-nums">{km(r.km)}</Td></tr>
          ))}
        </Table>
      </Card>
      <Card title="Trip log">
        <Table head={["Trip", "Vehicle", "Driver", "Destination", "Left", "Returned", "Odometer", "Distance"]} empty="No trips in this period.">
          {trips.map((t) => (
            <tr key={t.id}>
              <Td><TripLink id={t.id} number={t.number} /></Td>
              <Td>{t.registration_no}</Td><Td>{t.driver}</Td>
              <Td className="max-w-xs">{t.destination}<div className="text-xs text-ink/60">{t.purpose}</div></Td>
              <Td>{fmtDateTime(t.started_at, tz)}</Td>
              <Td>{t.ended_at ? fmtDateTime(t.ended_at, tz) : <Badge tone="amber">On the road</Badge>}</Td>
              <Td className="tabular-nums text-xs">{t.start_odometer?.toLocaleString("en-KE")} → {t.end_odometer?.toLocaleString("en-KE") ?? "…"}</Td>
              <Td className="tabular-nums font-semibold">{km(t.distance_km)}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function DriversSection() {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.driver.view")) return <NoAccess />;
  const canCreate = can(p, "fleet.driver.create");
  const { drivers, history, persons, units, vehicles } = await run(async (tx) => {
    const drivers = await listDrivers(tx, p);
    const createScope = scopeFor(p, "fleet.driver.create");
    return {
      drivers,
      history: await licenceHistory(tx, drivers.map((d) => d.id)),
      persons: canCreate ? await personsList(tx) : [],
      units: canCreate ? (await custodyUnits(tx)).filter((u) => createScope === "all" || createScope.has(u.id)) : [],
      vehicles: await loadVehicles(tx, p, today),
    };
  });
  const taken = new Set(drivers.map((d) => d.person_id));
  const classBoxes = (prefix: string) => (
    <fieldset className="md:col-span-2">
      <legend className={labelCls}>Licence classes</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {Object.entries(LICENCE_CLASSES).map(([c, label]) => (
          <label key={c} className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="classes" value={c} id={`${prefix}-${c}`} /> {label}</label>
        ))}
      </div>
    </fieldset>
  );
  const active = drivers.filter((d) => d.status === "active");
  return (
    <div className="space-y-5">
      <SectionIntro text="Drivers are people already registered in Church OS. Each has a home unit that manages them, and a licence with its NTSA classes and expiry. A renewal is a new licence record; the old one stays as history. Only active drivers with a current licence of the right class can be assigned to a trip." />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Active drivers" value={active.length} />
        <Stat label="Licence expiring in 30 days" value={active.filter((d) => expiryState(today, d.expires_on) === "expiring").length} />
        <Stat label="Licence expired or missing" value={active.filter((d) => ["expired", "missing"].includes(expiryState(today, d.expires_on))).length} />
      </div>
      <Card title="Drivers">
        <Table head={["Driver", "Unit", "Licence", "Classes", "Expires", "Can drive", "Trips", "Status", ...(canCreate ? ["Manage"] : [])]} empty="No drivers registered in your scope.">
          {drivers.map((d) => {
            const st = expiryState(today, d.expires_on);
            const mayManage = canCreate && can(p, "fleet.driver.create", { orgUnitId: d.org_unit_id });
            const fits = st === "expired" || st === "missing" || d.status !== "active" ? [] : vehicles.filter((v) => d.classes && licenceCovers(d.classes, v.body_type, v.seats) && !["disposed", "written_off"].includes(v.status));
            return (
              <tr key={d.id}>
                <Td className="font-semibold">{d.name}{d.phone && <div className="text-xs font-normal text-ink/60">{d.phone}</div>}</Td>
                <Td>{d.unit}</Td>
                <Td className="font-mono text-xs">{d.licence_no ?? "-"}{d.verified_ref && <div className="font-sans text-ink/60">Checked: {d.verified_ref}</div>}</Td>
                <Td>{(d.classes ?? []).join(", ") || "-"}</Td>
                <Td>{fmtDate(d.expires_on)} <Badge tone={EXPIRY_STATE[st].tone}>{EXPIRY_STATE[st].label}</Badge></Td>
                <Td className="max-w-[12rem] text-xs">{fits.map((v) => v.registration_no).join(", ") || "-"}</Td>
                <Td className="tabular-nums">{d.trips_done}<div className="text-xs text-ink/60">{km(d.km_driven)}</div></Td>
                <Td><Badge tone={d.status === "active" ? "mint" : "grey"}>{d.status === "active" ? "Active" : d.status === "suspended" ? "Suspended" : "Left"}</Badge>
                  {d.status_note && <div className="text-xs text-ink/60">{d.status_note}</div>}</Td>
                {canCreate && (
                  <Td>
                    {mayManage && (
                      <div className="space-y-2">
                        <details className="text-xs">
                          <summary className="cursor-pointer font-bold text-ocean">Renew licence</summary>
                          <ActionForm action={addLicence.bind(null, d.id)} submitLabel="Save licence" className="mt-2 grid min-w-72 gap-2">
                            <Field label="Licence number" name="licenceNo" id={`ln-${d.id}`} required defaultValue={d.licence_no ?? ""} />
                            <Field label="Issued" name="issuedOn" id={`li-${d.id}`} type="date" required />
                            <Field label="Expires" name="expiresOn" id={`le-${d.id}`} type="date" required />
                            <Field label="NTSA check reference" name="verifiedRef" id={`lv-${d.id}`} />
                            {classBoxes(`lc-${d.id}`)}
                          </ActionForm>
                        </details>
                        <details className="text-xs">
                          <summary className="cursor-pointer font-bold text-ocean">Status</summary>
                          <ActionForm action={setDriverStatus.bind(null, d.id)} submitLabel="Save" resetOnSuccess={false} className="mt-2 grid min-w-56 gap-2">
                            <Select label="Status" name="status" id={`ds-${d.id}`} defaultValue={d.status} options={opts({ active: "Active", suspended: "Suspended", left: "Left" })} />
                            <Field label="Reason" name="note" id={`dn-${d.id}`} defaultValue={d.status_note ?? ""} />
                          </ActionForm>
                        </details>
                      </div>
                    )}
                  </Td>
                )}
              </tr>
            );
          })}
        </Table>
      </Card>
      {canCreate && (
        <Card title="Register a driver">
          <ActionForm action={registerDriver} submitLabel="Register driver" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Select label="Person" name="personId" id="dr-person" required placeholder="Choose..." hint="Register the person first under Registration if they are not listed."
              options={persons.filter((x) => !taken.has(x.id)).map((x) => ({ value: x.id, label: x.name }))} />
            <Select label="Home unit" name="orgUnitId" id="dr-unit" required placeholder="Choose..." options={units.map((u) => ({ value: u.id, label: u.name }))} />
            <Field label="Phone" name="phone" id="dr-phone" placeholder="e.g. 0712 345678" />
            <Field label="Licence number" name="licenceNo" id="dr-licence" required />
            <Field label="Issued" name="issuedOn" id="dr-issued" type="date" required />
            <Field label="Expires" name="expiresOn" id="dr-expires" type="date" required />
            <Field label="NTSA check reference" name="verifiedRef" id="dr-verified" hint="e.g. eCitizen / TIMS search done" />
            {classBoxes("dr")}
          </ActionForm>
        </Card>
      )}
      <Card title="Licence history">
        <Table head={["Driver", "Licence", "Classes", "Issued", "Expires", "Recorded by", ""]} empty="No licences recorded.">
          {history.map((h) => {
            const d = drivers.find((x) => x.id === h.driver_id);
            return (
              <tr key={h.id} className={h.voided_at ? "text-ink/40 line-through" : ""}>
                <Td>{d?.name}</Td><Td className="font-mono text-xs">{h.licence_no}</Td><Td>{h.classes.join(", ")}</Td>
                <Td>{fmtDate(h.issued_on)}</Td><Td>{fmtDate(h.expires_on)}</Td><Td>{h.by}</Td>
                <Td className="no-underline">{h.voided_at ? <span className="text-xs no-underline">Void: {h.void_reason}</span>
                  : d && canCreate && can(p, "fleet.driver.create", { orgUnitId: d.org_unit_id }) && <VoidControl action={voidRecord.bind(null, "licence", h.id)} />}</Td>
              </tr>
            );
          })}
        </Table>
        <p className="mt-2 text-xs text-ink/60">Class needed: B for cars and pick-ups, A for motorcycles, D1 for vans of up to 14 passengers ({classesFor("minibus", 15).join("/")}), C for lorries. To confirm with NTSA and the insurer.</p>
      </Card>
    </div>
  );
}
