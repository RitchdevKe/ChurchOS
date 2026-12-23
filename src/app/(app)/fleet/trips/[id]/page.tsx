import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { listDrivers, listFuel, listTrips, odometers, tripEvents } from "@/lib/fleet/ops-queries";
import { FUEL_LEVELS, TRIP_STATUS, fuelLevel, isoToLocal, licenceCovers, expiryState } from "@/lib/fleet/ops";
import { kes } from "@/lib/fleet/catalog";
import { ActionForm } from "@/components/ActionForm";
import { RegistrationTag } from "@/components/RegistrationTag";
import { Badge, Card, Field, NoAccess, Table, Td, btnDanger, btnMint, btnPrimary, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { canSignOff, tripDecision } from "@/lib/fleet/booking";
import { approveTrip, cancelTrip, completeTrip, hodApproveTrip, rejectTrip, signOffTrip, startTrip } from "../../ops-actions";
import { Select } from "../../_sections/fields";

export const metadata = { title: "Trip · Fleet" };

const STEP: Record<string, string> = {
  requested: "Requested", hod_approved: "First approval (HOD)", approved: "Final approval (transport)", rejected: "Rejected", in_progress: "Started", completed: "Completed", cancelled: "Cancelled", signed_off: "Signed off (HOD)",
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireContext();
  const p = ctx.principal;
  const tz = ctx.tenant.timezone;
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [exists] = await tx`SELECT 1 FROM trips WHERE id = ${id}`;
    if (!exists) return null;
    const [t] = await listTrips(tx, p, { id });
    if (!t) return { t: null } as const;
    // Opening the request is reading its messages; a decision still waiting stays in Approvals.
    await tx`UPDATE notifications SET read_at = now() WHERE entity_type = 'trips' AND entity_id = ${id} AND user_id = ${ctx.user.id} AND read_at IS NULL`;
    const [events, drivers, odo, fuel] = await Promise.all([
      tripEvents(tx, id),
      tripDecision(p, t) === "transport" ? listDrivers(tx, p, { permission: "fleet.trip.approve" }) : Promise.resolve([]),
      odometers(tx, [t.vehicle_id]),
      can(p, "fleet.upkeep.view") ? listFuel(tx, p, { vehicleIds: [t.vehicle_id] }) : Promise.resolve([]),
    ]);
    return { t, events, drivers, odo: odo.get(t.vehicle_id) ?? null, fuel: fuel.filter((f) => f.trip_id === id) } as const;
  });
  if (!data) notFound();
  if (!data.t) return <NoAccess />;
  const { t, events, drivers, odo, fuel } = data;
  const at = { orgUnitId: t.org_unit_id };
  const mine = t.requested_by === ctx.user.id;
  const decision = tripDecision(p, t);
  const waiting = t.status === "requested" || t.status === "hod_approved";
  const st = TRIP_STATUS[t.status];
  const today = isoToLocal(new Date(), tz).slice(0, 10);
  const eligible = drivers.filter((d) => d.status === "active" && d.classes && licenceCovers(d.classes, t.body_type, t.seats)
    && expiryState(today, d.expires_on) !== "expired");
  const nowLocal = isoToLocal(new Date(), tz);

  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Fleet <span className="mx-1 text-ice/50">›</span> <Link href="/fleet/logistics" className="hover:underline">Trips &amp; workbook</Link>
        </nav>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-black tracking-tight">{t.number}</h1>
          <span className="inline-flex rounded-full bg-white"><Badge tone={st.tone}>{st.label}</Badge></span>
        </div>
        <p className="mt-1 text-sm text-ice/85">{t.registration_no} · {t.make} {t.model} · {t.unit}{t.requesting_unit_id !== t.org_unit_id ? ` · for ${t.requesting_unit}` : ""}</p>
      </header>
      <RegistrationTag className="-mt-2 mb-5" refs={[{ kind: "vehicle", id: t.vehicle_id }, { kind: "driver", id: t.driver_id }, { kind: "org_unit", id: t.org_unit_id }]} />

      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          <TripSteps status={t.status} hod={t.hod_decided_by_name} transport={t.decided_by_name} rejectedAtHod={t.status === "rejected" && !t.hod_decided_by} />
          <Card title="Trip">
            <dl className="grid grid-cols-[7rem_1fr] gap-x-4 gap-y-2.5 text-sm">
              <dt className="text-ink/60">Destination</dt><dd className="font-semibold">{t.destination}</dd>
              <dt className="text-ink/60">Purpose</dt><dd>{t.purpose}</dd>
              <dt className="text-ink/60">Booked out</dt><dd>{fmtDateTime(t.depart_at, tz)}</dd>
              <dt className="text-ink/60">Booked back</dt><dd>{fmtDateTime(t.return_at, tz)}</dd>
              <dt className="text-ink/60">Driver</dt><dd>{t.driver ?? "Not assigned yet"}</dd>
              <dt className="text-ink/60">Passengers</dt><dd>{t.passengers}</dd>
              {t.started_at && <><dt className="text-ink/60">Left</dt><dd>{fmtDateTime(t.started_at, tz)}<br />{t.start_odometer?.toLocaleString("en-KE")} km · Fuel: {fuelLevel(t.start_fuel)}</dd></>}
              {t.ended_at && <><dt className="text-ink/60">Returned</dt><dd>{fmtDateTime(t.ended_at, tz)}<br />{t.end_odometer?.toLocaleString("en-KE")} km · Fuel: {fuelLevel(t.end_fuel)}</dd></>}
              {t.distance_km != null && <><dt className="text-ink/60">Distance</dt><dd className="font-bold">{t.distance_km.toLocaleString("en-KE")} km</dd></>}
              {t.hod_note && <><dt className="text-ink/60">HOD&apos;s note</dt><dd>{t.hod_note}</dd></>}
              {t.decision_note && <><dt className="text-ink/60">Approver&apos;s note</dt><dd>{t.decision_note}</dd></>}
              {t.signed_off_at && <><dt className="text-ink/60">Signed off</dt><dd>{t.signed_off_by_name}, {fmtDateTime(t.signed_off_at, tz)}{t.signoff_note && <><br />{t.signoff_note}</>}</dd></>}
              {t.completion_note && <><dt className="text-ink/60">Driver&apos;s note</dt><dd>{t.completion_note}</dd></>}
            </dl>
          </Card>
          {fuel.length > 0 && (
            <Card title="Fuel on this trip">
              <Table head={["When", "Litres", "Amount", "Station"]}>
                {fuel.map((f) => (
                  <tr key={f.id} className={f.voided_at ? "text-ink/40 line-through" : ""}>
                    <Td>{fmtDateTime(f.filled_at, tz)}</Td><Td className="tabular-nums">{Number(f.litres)}</Td><Td className="tabular-nums">{kes(f.amount_minor)}</Td><Td>{f.station}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}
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

        <aside id="action" className="scroll-mt-24 space-y-5">
          {canSignOff(p, t) && (
            <Card title="Head of department sign-off">
              <p className="mb-3 text-sm text-ink/70">Check the times, odometer and fuel against the trip you approved. Signing closes the workbook entry.</p>
              <ActionForm action={signOffTrip.bind(null, id)} submitLabel="Sign off" submitClassName={`${btnPrimary} w-full`} className="space-y-3">
                <Field label="Note (optional)" name="note" id="so-note" maxLength={300} />
              </ActionForm>
            </Card>
          )}
          {waiting && !decision && mine && (
            <Card title="Approval"><p className="text-sm text-ink/70">{t.status === "requested"
              ? "Your request is with the head of department. The transport office approves after that."
              : "The head of department approved. Your request is now with the transport office."}</p></Card>
          )}
          {decision && (
            <Card title={decision === "hod" ? "First approval (HOD)" : "Final approval (transport)"}>
              <p className="mb-3 text-sm text-ink/70">{decision === "hod"
                ? "Approving sends the request to the transport office, which confirms the vehicle and driver."
                : "Approving books the vehicle. It checks the driver's licence, the insurance (and inspection where required) for the whole trip, and that both are free."}</p>
              <ActionForm action={(decision === "hod" ? hodApproveTrip : approveTrip).bind(null, id)} submitLabel="Approve" submitClassName={`${btnPrimary} w-full`} className="space-y-3">
                {decision === "transport" && (
                  <Select label="Driver" name="driverId" id="ap-driver" defaultValue={t.driver_id} placeholder={t.driver_id ? undefined : "Choose..."}
                    required={!t.driver_id} hint={`Drivers licensed for ${t.registration_no}.`}
                    options={eligible.map((d) => ({ value: d.id, label: `${d.name} (${(d.classes ?? []).join(", ")})` }))} />
                )}
                <Field label="Note (optional)" name="note" id="ap-note" maxLength={300} />
              </ActionForm>
              <ActionForm action={rejectTrip.bind(null, id, decision)} submitLabel="Reject" submitClassName={`${btnDanger} w-full`} className="mt-4 space-y-2">
                <label className={labelCls} htmlFor="rj-note">Why it is rejected</label>
                <textarea id="rj-note" name="note" required minLength={3} maxLength={300} rows={2} className={inputCls} />
              </ActionForm>
            </Card>
          )}
          {t.status === "approved" && can(p, "fleet.trip.post", at) && (
            <Card title="Record departure">
              <ActionForm action={startTrip.bind(null, id)} submitLabel="Vehicle has left" submitClassName={`${btnPrimary} w-full`} className="space-y-3">
                <Field label="Left at" name="startedAt" id="st-at" type="datetime-local" required defaultValue={nowLocal} max={nowLocal} />
                <Field label="Odometer (km)" name="startOdometer" id="st-odo" required inputMode="numeric" defaultValue={odo?.reading ?? ""}
                  hint={odo ? `Last reading ${odo.reading.toLocaleString("en-KE")} km, ${fmtDateTime(odo.at, tz)}` : "No earlier reading"} />
                <Select label="Fuel level" name="startFuel" id="st-fuel" required placeholder="Choose..." options={FUEL_LEVELS.map((label, i) => ({ value: String(i), label }))} />
              </ActionForm>
            </Card>
          )}
          {t.status === "in_progress" && can(p, "fleet.trip.post", at) && (
            <Card title="Record return">
              <ActionForm action={completeTrip.bind(null, id)} submitLabel="Vehicle is back" submitClassName={`${btnPrimary} w-full`} className="space-y-3">
                <Field label="Returned at" name="endedAt" id="ct-at" type="datetime-local" required defaultValue={nowLocal} max={nowLocal} />
                <Field label="Odometer (km)" name="endOdometer" id="ct-odo" required inputMode="numeric"
                  hint={`Left at ${t.start_odometer?.toLocaleString("en-KE")} km`} />
                <Select label="Fuel level" name="endFuel" id="ct-fuel" required placeholder="Choose..." options={FUEL_LEVELS.map((label, i) => ({ value: String(i), label }))}
                  hint={`Left with: ${fuelLevel(t.start_fuel)}`} />
                <Field label="Note (optional)" name="note" id="ct-note" maxLength={500} placeholder="e.g. Fuelled at Kenol; tyre pressure low" />
              </ActionForm>
            </Card>
          )}
          {["requested", "hod_approved", "approved"].includes(t.status) && can(p, "fleet.trip.create") && (mine || (!decision
            && (can(p, "fleet.trip.approve", at) || can(p, "fleet.trip.verify", { orgUnitId: t.requesting_unit_id })))) && (
            <Card title="Cancel">
              <ActionForm action={cancelTrip.bind(null, id)} submitLabel="Cancel trip" submitClassName={btnDanger} className="space-y-2"
                confirm="Cancel this trip? It stays on record as cancelled.">
                <label className={labelCls} htmlFor="cn-note">Reason</label>
                <input id="cn-note" name="note" required minLength={3} maxLength={300} className={inputCls} />
              </ActionForm>
            </Card>
          )}
          <Card title="Record">
            <ul className="space-y-1 text-xs text-ink/70">
              <li>Requested by {t.requested_by_name}, {fmtDateTime(t.requested_at, tz)}</li>
              {t.hod_decided_at && <li>First approval by {t.hod_decided_by_name}, {fmtDateTime(t.hod_decided_at, tz)}</li>}
              {t.decided_at && <li>{t.status === "rejected" ? "Rejected" : "Approved"} by {t.decided_by_name}, {fmtDateTime(t.decided_at, tz)}</li>}
              {t.cancelled_at && <li>Cancelled {fmtDateTime(t.cancelled_at, tz)}</li>}
            </ul>
            {can(p, "fleet.vehicle.view", at) && <Link href={`/fleet/vehicles/${t.vehicle_id}`} className="mt-2 inline-block text-xs font-bold text-ocean underline">Open the vehicle</Link>}
          </Card>
        </aside>
      </div>
    </>
  );
}

/** Where the request is: asked, head of department, transport office. */
function TripSteps({ status, hod, transport, rejectedAtHod }: { status: string; hod: string | null; transport: string | null; rejectedAtHod: boolean }) {
  const passedHod = !["requested", "rejected", "cancelled"].includes(status) || !!hod;
  const passedTransport = ["approved", "in_progress", "completed"].includes(status);
  const closed = status === "cancelled" || status === "rejected";
  const steps = [
    { label: "Requested", who: null as string | null, state: "done" },
    { label: "Head of department", who: hod ?? (rejectedAtHod ? transport : null), state: rejectedAtHod ? "rejected" : passedHod ? "done" : closed ? "off" : "now" },
    { label: "Transport office", who: rejectedAtHod ? null : transport,
      state: status === "rejected" && !rejectedAtHod ? "rejected" : passedTransport ? "done" : closed || !passedHod ? "off" : "now" },
  ];
  const look: Record<string, string> = { done: "bg-mint text-ocean-950", now: "bg-ocean text-white", rejected: "bg-red-700 text-white", off: "bg-ice-200 text-ink/60" };
  const say: Record<string, string> = { done: "Done", now: "Waiting", rejected: "Rejected", off: "Not reached" };
  return (
    <ol className="grid grid-cols-3 gap-2 rounded-2xl border border-ice-200 bg-white p-4 shadow-sm" aria-label="Approval steps">
      {steps.map((s, i) => (
        <li key={s.label} className="text-center">
          <span className={`mx-auto grid h-9 w-9 place-items-center rounded-full text-sm font-black ${look[s.state]}`}>{i + 1}</span>
          <div className="mt-1.5 text-xs font-bold text-ocean">{s.label}</div>
          <div className="text-xs text-ink/70">{s.who ? `${say[s.state]} · ${s.who}` : say[s.state]}</div>
        </li>
      ))}
    </ol>
  );
}
