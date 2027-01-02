"use client";

import Link from "next/link";
import { startTransition, useActionState, useState, useTransition } from "react";
import { CarFront, Check, ChevronLeft, CircleCheckBig } from "lucide-react";
import type { BookableVehicle } from "@/lib/fleet/booking";
import { Field, btnGhost, btnPrimary, inputCls, labelCls } from "@/components/ui";
import { findVehicles, requestTrip } from "../../fleet/ops-actions";

const STEPS = ["Trip", "Vehicle", "Review"];
const when = (local: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
  .format(new Date(`${local}:00Z`));

/** Ask for a vehicle in three short steps: the trip, a free vehicle, then check and send. */
export function VehicleRequest({ units, departAt, returnAt }: { units: { id: string; name: string }[]; departAt: string; returnAt: string }) {
  const [step, setStep] = useState(0);
  const [trip, setTrip] = useState({ requestingUnitId: units.length === 1 ? units[0].id : "", departAt, returnAt, destination: "", purpose: "", passengers: "0" });
  const [vehicles, setVehicles] = useState<BookableVehicle[]>([]);
  const [vehicle, setVehicle] = useState<BookableVehicle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, load] = useTransition();
  const [sent, send, sending] = useActionState(requestTrip, undefined);
  const set = (k: keyof typeof trip) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setTrip((t) => ({ ...t, [k]: e.target.value }));

  function toVehicles(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    load(async () => {
      const r = await findVehicles({ departAt: trip.departAt, returnAt: trip.returnAt, passengers: Number(trip.passengers) || 0 });
      if (r.error) { setError(r.error); return; }
      setVehicles(r.vehicles ?? []);
      setVehicle(null);
      setStep(1);
    });
  }
  function submit() {
    const form = new FormData();
    for (const [k, v] of Object.entries(trip)) form.set(k, v);
    form.set("vehicleId", vehicle!.id);
    startTransition(() => send(form));
  }

  if (sent?.ok) {
    return (
      <div className="mx-auto max-w-md pt-8 text-center">
        <CircleCheckBig aria-hidden className="mx-auto h-16 w-16 text-mint-600" />
        <h1 className="mt-4 text-2xl font-extrabold text-ocean">Request sent</h1>
        <p role="status" className="mt-2 text-ink/75">{sent.ok}</p>
        <div className="mt-6 grid gap-2">
          <Link href="/requests" className={btnPrimary}>See my requests</Link>
          <Link href="/home" className={btnGhost}>Back to Quick stats</Link>
        </div>
      </div>
    );
  }

  const unitName = units.find((u) => u.id === trip.requestingUnitId)?.name;
  const groups = [...new Set(vehicles.map((v) => v.unit))];
  const free = vehicles.filter((v) => v.free).length;
  return (
    <div className="mx-auto max-w-xl">
      <div className="mb-4 flex items-center gap-2">
        {step > 0 && <button type="button" aria-label="Back" onClick={() => setStep(step - 1)} className="grid h-11 w-11 place-items-center rounded-lg text-ocean hover:bg-white"><ChevronLeft className="h-6 w-6" /></button>}
        <h1 className="text-xl font-extrabold text-ocean sm:text-2xl">Request a vehicle</h1>
      </div>
      <ol aria-label="Steps" className="mb-5 grid grid-cols-3 gap-2">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? "step" : undefined} className={`border-t-4 pt-1.5 text-xs font-bold ${i <= step ? "border-mint text-ocean" : "border-ice-200 text-ink/60"}`}>{i + 1}. {s}</li>
        ))}
      </ol>

      {step === 0 && (
        <form onSubmit={toVehicles} className="space-y-4 rounded-2xl border border-ice-200 bg-white p-4 shadow-sm sm:p-5">
          {units.length !== 1 && (
            <div>
              <label className={labelCls} htmlFor="unit">Department or parish</label>
              <select id="unit" required value={trip.requestingUnitId} onChange={set("requestingUnitId")} className={inputCls}>
                <option value="">Choose...</option>
                {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
          )}
          <Field label="Destination" name="destination" required minLength={2} maxLength={200} value={trip.destination} onChange={set("destination")} placeholder="e.g. Thika" />
          <Field label="Reason for the trip" name="purpose" required minLength={3} maxLength={300} value={trip.purpose} onChange={set("purpose")} placeholder="e.g. Deanery meeting" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Leaving" name="departAt" type="datetime-local" required value={trip.departAt} onChange={set("departAt")} />
            <Field label="Coming back" name="returnAt" type="datetime-local" required value={trip.returnAt} min={trip.departAt} onChange={set("returnAt")} />
          </div>
          <Field label="Passengers, besides the driver" name="passengers" type="number" inputMode="numeric" min={0} max={90} required value={trip.passengers} onChange={set("passengers")} />
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{error}</p>}
          <button disabled={loading} className={`${btnPrimary} w-full`}>{loading ? "Finding vehicles..." : "See available vehicles"}</button>
        </form>
      )}

      {step === 1 && (
        <div>
          <p className="mb-3 text-sm text-ink/75">{free ? `${free} available from ${when(trip.departAt)} to ${when(trip.returnAt)}.` : "No vehicle is available for those times. Go back and try other times."}</p>
          {groups.map((g) => (
            <section key={g} className="mb-4">
              <h2 className="mb-2 text-sm font-extrabold text-ocean">{g}</h2>
              <ul className="space-y-2">
                {vehicles.filter((v) => v.unit === g).sort((a, b) => Number(b.free) - Number(a.free)).map((v) => (
                  <li key={v.id}>
                    <button type="button" disabled={!v.free} onClick={() => { setVehicle(v); setStep(2); }}
                      className="flex w-full items-center gap-3 rounded-2xl border border-ice-200 bg-white p-4 text-left shadow-sm enabled:hover:border-ocean disabled:bg-ice-50">
                      <CarFront aria-hidden className={`h-7 w-7 shrink-0 ${v.free ? "text-ocean" : "text-ink/40"}`} />
                      <span className="min-w-0 flex-1">
                        <span className={`block font-extrabold ${v.free ? "text-ocean" : "text-ink/65"}`}>{v.registration_no}</span>
                        <span className="block text-sm text-ink/75">{v.make} {v.model}{v.seats ? ` · ${v.seats} seats` : ""}</span>
                      </span>
                      <span className={`shrink-0 text-right text-xs font-bold ${v.free ? "text-ocean" : "max-w-28 text-ink/65"}`}>{v.free ? <><Check aria-hidden className="mr-1 inline h-4 w-4" />Available</> : v.why}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {step === 2 && vehicle && (
        <div className="rounded-2xl border border-ice-200 bg-white p-4 shadow-sm sm:p-5">
          <dl className="divide-y divide-ice-200 text-sm">
            {[["Vehicle", `${vehicle.registration_no} · ${vehicle.make} ${vehicle.model}`], ["For", unitName], ["Destination", trip.destination], ["Reason", trip.purpose],
              ["Leaving", when(trip.departAt)], ["Coming back", when(trip.returnAt)], ["Passengers", trip.passengers]].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 py-3"><dt className="text-ink/65">{k}</dt><dd className="text-right font-bold text-ocean">{v}</dd></div>
            ))}
          </dl>
          <p className="mt-3 text-sm text-ink/75">The head of department approves first, then the transport office, who assigns the driver.</p>
          {sent?.error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{sent.error}</p>}
          <button type="button" onClick={submit} disabled={sending} className={`${btnPrimary} mt-4 w-full`}>{sending ? "Sending..." : "Send request"}</button>
        </div>
      )}
    </div>
  );
}
