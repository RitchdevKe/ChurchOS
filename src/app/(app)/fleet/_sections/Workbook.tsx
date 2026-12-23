import Link from "next/link";
import { Fuel, LogIn, LogOut } from "lucide-react";
import { can } from "@/lib/rbac/authz";
import { loadVehicles } from "@/lib/fleet/queries";
import { listTrips, type TripRow } from "@/lib/fleet/ops-queries";
import { canSignOff } from "@/lib/fleet/booking";
import { fuelLevel } from "@/lib/fleet/ops";
import { Badge, Card, NoAccess, SectionIntro, Stat, btnGhost, btnPrimary, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { ctxTx } from "./Fleet";

const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const km = (n: number | null | undefined) => (n == null ? "-" : `${n.toLocaleString("en-KE")} km`);

/**
 * The vehicle workbook: when each vehicle left and came back, its odometer and fuel both times,
 * and the head of department's signature. Entries come from trips, so nothing is written twice.
 */
export async function WorkbookSection({ from, to, vehicle }: { from?: string; to?: string; vehicle?: string }) {
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.trip.view")) return <NoAccess />;
  const tz = ctx.tenant.timezone;
  const start = isDate(from) ? from! : `${today.slice(0, 8)}01`;
  const end = isDate(to) ? to! : today;
  const vehicleId = vehicle && /^[0-9a-f-]{36}$/i.test(vehicle) ? vehicle : undefined;
  const { out, ready, unsigned, entries, vehicles } = await run(async (tx) => ({
    out: await listTrips(tx, p, { status: ["in_progress"] }),
    ready: (await listTrips(tx, p, { status: ["approved"] })).reverse(),
    unsigned: await listTrips(tx, p, { unsigned: true }),
    entries: await listTrips(tx, p, { status: ["in_progress", "completed"], from: start, to: end, vehicleId, limit: 500 }),
    vehicles: await loadVehicles(tx, p, today),
  }));
  const late = out.filter((t) => new Date(t.return_at).getTime() < Date.now());
  const distance = entries.reduce((a, t) => a + (t.distance_km ?? 0), 0);
  const mayPost = (t: TripRow) => can(p, "fleet.trip.post", { orgUnitId: t.org_unit_id });

  return (
    <div className="space-y-5">
      <SectionIntro text="Record each vehicle as it leaves and as it returns, with the odometer and fuel level. The head of department then signs the entry off." />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat label="Out now" value={out.length} hint={late.length ? `${late.length} late back` : undefined} />
        <Stat label="Ready to leave" value={ready.length} />
        <Stat label="Waiting for sign-off" value={unsigned.length} />
        <Stat label="Distance" value={km(distance)} hint={`${fmtDate(start)} to ${fmtDate(end)}`} />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Group title="Out now" empty="No vehicle is out.">
          {out.map((t) => (
            <Line key={t.id} t={t} note={<>Left {fmtDateTime(t.started_at, tz)}, due back {fmtDateTime(t.return_at, tz)}</>}
              badge={late.includes(t) ? <Badge tone="amber">Late back</Badge> : <Badge tone="ocean">On the road</Badge>} action={mayPost(t) ? "Record return" : undefined} />
          ))}
        </Group>
        <Group title="Ready to leave" empty="No approved trip is waiting to leave.">
          {ready.map((t) => (
            <Line key={t.id} t={t} note={<>Booked for {fmtDateTime(t.depart_at, tz)}</>} badge={<Badge tone="mint">Approved</Badge>} action={mayPost(t) ? "Record departure" : undefined} />
          ))}
        </Group>
      </div>
      {unsigned.length > 0 && (
        <Group title="Waiting for the head of department to sign">
          {unsigned.map((t) => (
            <Line key={t.id} t={t} note={<>Returned {fmtDateTime(t.ended_at, tz)} · {km(t.distance_km)}</>} badge={<Badge tone="amber">Not signed</Badge>} action={canSignOff(p, t) ? "Sign off" : undefined} />
          ))}
        </Group>
      )}

      <Card title="Workbook entries">
        <form className="mb-4 grid grid-cols-2 items-end gap-3 lg:grid-cols-[1fr_1fr_2fr_auto]" method="get">
          <input type="hidden" name="tab" value="trips" />
          <div><label className={labelCls} htmlFor="wb-from">From</label><input id="wb-from" type="date" name="from" defaultValue={start} className={inputCls} /></div>
          <div><label className={labelCls} htmlFor="wb-to">To</label><input id="wb-to" type="date" name="to" defaultValue={end} className={inputCls} /></div>
          <div className="col-span-2 lg:col-span-1"><label className={labelCls} htmlFor="wb-veh">Vehicle</label>
            <select id="wb-veh" name="vehicle" defaultValue={vehicleId ?? ""} className={inputCls}>
              <option value="">All vehicles</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.registration_no} · {v.make} {v.model}</option>)}
            </select></div>
          <button className={`${btnGhost} col-span-2 min-h-11 lg:col-span-1`}>Show</button>
        </form>
        {entries.length === 0 ? <p className="py-4 text-center text-sm text-ink/60">No vehicle left in this period.</p> : (
          <ul className="divide-y divide-ice-200">{entries.map((t) => <Entry key={t.id} t={t} tz={tz} />)}</ul>
        )}
      </Card>
    </div>
  );
}

function Group({ title, empty, children }: { title: string; empty?: string; children: React.ReactNode[] }) {
  return (
    <section>
      <h2 className="mb-2 font-extrabold text-ocean">{title}</h2>
      {children.length ? <ul className="space-y-2">{children}</ul> : <Card><p className="text-sm text-ink/70">{empty}</p></Card>}
    </section>
  );
}

function Line({ t, note, badge, action }: { t: TripRow; note: React.ReactNode; badge: React.ReactNode; action?: string }) {
  return (
    <li className="rounded-2xl border border-ice-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <Link href={`/fleet/trips/${t.id}`} className="font-black text-ocean hover:underline">{t.registration_no}</Link>{badge}
      </div>
      <p className="text-sm">{t.destination} · {t.driver}</p>
      <p className="text-xs text-ink/65">{note} · {t.requesting_unit}</p>
      {action && <Link href={`/fleet/trips/${t.id}#action`} className={`${btnPrimary} mt-3 w-full sm:w-auto`}>{action}</Link>}
    </li>
  );
}

function Entry({ t, tz }: { t: TripRow; tz: string }) {
  const side = (label: string, icon: React.ReactNode, at: Date | null, odo: number | null, fuel: number | null) => (
    <div>
      <p className="flex items-center gap-1.5 text-xs font-bold text-ocean">{icon}{label}</p>
      {at ? <><p className="text-sm">{fmtDateTime(at, tz)}</p><p className="text-sm tabular-nums">{km(odo)}</p>
        <p className="flex items-center gap-1 text-sm"><Fuel aria-hidden className="h-3.5 w-3.5 text-ocean" /><span className="sr-only">Fuel: </span>{fuelLevel(fuel)}</p></>
        : <p className="text-sm text-ink/60">Not yet</p>}
    </div>
  );
  return (
    <li className="grid gap-3 py-4 lg:grid-cols-[1.4fr_2fr_1fr] lg:gap-5">
      <div>
        <p><span className="font-black text-ocean">{t.registration_no}</span> <Link href={`/fleet/trips/${t.id}`} className="ml-1 text-xs font-bold text-ocean underline">{t.number}</Link></p>
        <p className="text-sm">{t.destination}</p><p className="text-xs text-ink/65">{t.driver} · {t.requesting_unit}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {side("Left", <LogOut aria-hidden className="h-3.5 w-3.5" />, t.started_at, t.start_odometer, t.start_fuel)}
        {side("Returned", <LogIn aria-hidden className="h-3.5 w-3.5" />, t.ended_at, t.end_odometer, t.end_fuel)}
      </div>
      <div className="flex items-start justify-between gap-2 lg:block">
        <p className="text-sm font-bold tabular-nums">{km(t.distance_km)}</p>
        {t.status === "in_progress" ? <Badge tone="ocean">On the road</Badge>
          : t.signed_off_at ? <p className="text-xs text-ink/70"><Badge tone="mint">Signed</Badge> <span className="block lg:mt-1">{t.signed_off_by_name}</span></p>
          : t.end_fuel != null ? <Badge tone="amber">Not signed</Badge> : <Badge tone="grey">Before the workbook</Badge>}
      </div>
    </li>
  );
}
