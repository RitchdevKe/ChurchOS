import type postgres from "postgres";

type Sql = postgres.Sql;

/**
 * Fleet operations demo data (fictional people, stations and garages):
 * drivers with NTSA licences (one expired), service schedules, a history of
 * trips, fuel and services that agree on the odometer, a trip on the road,
 * one approved, one awaiting the parish priest, one rejected and one cancelled,
 * one suspicious fill, and inspection certificates (one expiring soon).
 * ASSUMPTION: licence classes per vehicle and required documents are demo
 * settings to confirm with NTSA and the Diocese.
 */
export async function seedFleetOps(t: Sql, s: {
  T1: string; u1: Record<string, string>; users1: Record<string, string>;
  person: (tenantId: string, name: string, category: string, title?: string | null) => Promise<string>;
}) {
  const { T1, u1, users1 } = s;
  const veh = Object.fromEntries((await t<{ id: string; registration_no: string }[]>`
    SELECT id, registration_no FROM vehicles WHERE tenant_id = ${T1}`).map((v) => [v.registration_no, v.id]));
  const hilux = veh["KCZ 115T"], bike = veh["KMFA 345C"], prado = veh["KDA 482M"], hiace = veh["KDE 903Q"], pajero = veh["KCX 260B"];
  if (!hilux || !bike || !prado || !hiace || !pajero) return;
  const fleetSJ = users1.fleetSJ, priest = users1.priestSJ, fleet = users1.fleet;
  if (!fleetSJ || !priest || !fleet) return;

  const DAY = 86400_000;
  const now = Date.now();
  /** A Nairobi wall-clock time `days` from today, as an instant. */
  const at = (days: number, hhmm: string) => {
    const d = new Date(now + days * DAY + 3 * 3600_000).toISOString().slice(0, 10);
    return new Date(`${d}T${hhmm}:00+03:00`);
  };
  const dateOf = (days: number) => new Date(now + days * DAY + 3 * 3600_000).toISOString().slice(0, 10);

  // Service schedules and tank sizes.
  for (const [id, km, months, tank] of [[prado, 10000, 12, 87], [hilux, 5000, 6, 80], [hiace, 5000, 6, 70], [bike, 3000, 6, 12], [pajero, 10000, 12, 90]] as const) {
    await t`UPDATE vehicles SET service_interval_km = ${km}, service_interval_months = ${months}, tank_litres = ${tank} WHERE id = ${id}`;
  }

  // Drivers: people from Registration.
  const [catechist] = await t<{ id: string }[]>`SELECT id FROM persons WHERE tenant_id = ${T1} AND full_name = 'Joseph Gitau' LIMIT 1`;
  const pSamuel = await s.person(T1, "Samuel Mwangi", "lay");
  const pDaniel = await s.person(T1, "Daniel Kariuki", "lay");
  const pPaul = await s.person(T1, "Paul Njenga", "lay");
  const driver = async (personId: string, unit: string, phone: string, lic: string, classes: string[], issued: string, expires: string, by: string) => {
    const [d] = await t<{ id: string }[]>`INSERT INTO drivers (tenant_id, person_id, org_unit_id, phone, created_by, updated_by)
      VALUES (${T1}, ${personId}, ${unit}, ${phone}, ${by}, ${by}) RETURNING id`;
    await t`INSERT INTO driver_licences (tenant_id, driver_id, licence_no, classes, issued_on, expires_on, verified_ref, created_by)
            VALUES (${T1}, ${d.id}, ${lic}, ${classes}, ${issued}, ${expires}, 'Demo NTSA check', ${by})`;
    return d.id;
  };
  const samuel = await driver(pSamuel, u1.stJoseph, "0712 000101", "DEMO-DL-48213", ["B", "C1"], dateOf(-700), dateOf(395), fleetSJ);
  const gitau = catechist ? await driver(catechist.id, u1.kambi, "0712 000102", "DEMO-DL-55102", ["A2", "B"], dateOf(-400), dateOf(25), fleetSJ) : null;
  const daniel = await driver(pDaniel, u1.dio, "0712 000103", "DEMO-DL-30977", ["B", "D1"], dateOf(-1000), dateOf(800), fleet);
  // An earlier licence kept as history, then the renewal.
  await t`INSERT INTO driver_licences (tenant_id, driver_id, licence_no, classes, issued_on, expires_on, created_by)
          VALUES (${T1}, ${daniel}, 'DEMO-DL-30977', ${["B"]}, ${dateOf(-2800)}, ${dateOf(-1001)}, ${fleet})`;
  await driver(pPaul, u1.holyFamily, "0712 000104", "DEMO-DL-61450", ["B"], dateOf(-1200), dateOf(-40), fleet);

  // ---------------------------------------------------------------------------
  // Odometer timelines: each vehicle's events in time order with rising readings.
  const seq = new Map<string, number>();
  const nextNumber = async (unitCode: string, year: number) => {
    const k = `${unitCode}|${year}`;
    const v = (seq.get(k) ?? 0) + 1;
    seq.set(k, v);
    await t`INSERT INTO document_sequences (tenant_id, document, scope_key, year, last_value) VALUES (${T1}, 'trip', ${unitCode}, ${year}, ${v})
            ON CONFLICT (tenant_id, document, scope_key, year) DO UPDATE SET last_value = EXCLUDED.last_value`;
    return `TRP-${unitCode.replace(/[^A-Za-z0-9]/g, "")}-${year}-${String(v).padStart(5, "0")}`;
  };
  const unitCode = Object.fromEntries((await t<{ id: string; code: string }[]>`SELECT id, code FROM org_units WHERE tenant_id = ${T1}`).map((u) => [u.id, u.code]));

  type Trip = { vehicle: string; unit: string; driver: string | null; dest: string; purpose: string; pax: number; out: Date; back: Date;
    to: "requested" | "hod_approved" | "approved" | "rejected" | "in_progress" | "completed" | "cancelled"; startOdo?: number; endOdo?: number; note?: string };
  async function trip(o: Trip) {
    const number = await nextNumber(unitCode[o.unit], o.out.getUTCFullYear());
    const requestedAt = new Date(Math.min(o.out.getTime() - 2 * DAY, now - 60_000));
    const [r] = await t<{ id: string }[]>`
      INSERT INTO trips (tenant_id, number, vehicle_id, driver_id, org_unit_id, purpose, destination, passengers, depart_at, return_at, requested_by, requested_at)
      VALUES (${T1}, ${number}, ${o.vehicle}, ${o.driver}, ${o.unit}, ${o.purpose}, ${o.dest}, ${o.pax}, ${o.out}, ${o.back}, ${fleetSJ}, ${requestedAt}) RETURNING id`;
    const ev = (from: string | null, to: string, actor: string, note: string | null, when: Date) =>
      t`INSERT INTO trip_events (tenant_id, trip_id, from_status, to_status, note, actor_user_id, occurred_at) VALUES (${T1}, ${r.id}, ${from}, ${to}, ${note}, ${actor}, ${when})`;
    await ev(null, "requested", fleetSJ, null, requestedAt);
    if (o.to === "requested") return r.id;
    const hodDecided = new Date(Math.max(requestedAt.getTime() + 1000, Math.min(requestedAt.getTime() + 2 * 3600_000, now - 45_000)));
    const decided = new Date(Math.max(hodDecided.getTime() + 1000, Math.min(requestedAt.getTime() + 3 * 3600_000, now - 30_000)));
    if (o.to === "rejected") {
      await t`UPDATE trips SET status = 'rejected', decided_by = ${priest}, decided_at = ${decided}, decision_note = ${o.note!} WHERE id = ${r.id}`;
      await ev("requested", "rejected", priest, o.note!, decided);
      return r.id;
    }
    if (o.to === "cancelled") {
      await t`UPDATE trips SET status = 'cancelled', cancelled_by = ${fleetSJ}, cancelled_at = ${decided} WHERE id = ${r.id}`;
      await ev("requested", "cancelled", fleetSJ, o.note!, decided);
      return r.id;
    }
    // Two levels: the parish priest as head, then the transport office.
    await t`UPDATE trips SET status = 'hod_approved', hod_decided_by = ${priest}, hod_decided_at = ${hodDecided} WHERE id = ${r.id}`;
    await ev("requested", "hod_approved", priest, null, hodDecided);
    if (o.to === "hod_approved") return r.id;
    await t`UPDATE trips SET status = 'approved', decided_by = ${fleet}, decided_at = ${decided} WHERE id = ${r.id}`;
    await ev("hod_approved", "approved", fleet, null, decided);
    if (o.to === "approved") return r.id;
    await t`UPDATE trips SET status = 'in_progress', started_at = ${o.out}, start_odometer = ${o.startOdo!}, start_fuel = 6 WHERE id = ${r.id}`;
    await ev("approved", "in_progress", fleetSJ, `Odometer ${o.startOdo!.toLocaleString("en-KE")} km`, o.out);
    if (o.to === "in_progress") return r.id;
    await t`UPDATE trips SET status = 'completed', ended_at = ${o.back}, end_odometer = ${o.endOdo!}, completion_note = ${o.note ?? null}, end_fuel = 4 WHERE id = ${r.id}`;
    await ev("in_progress", "completed", fleetSJ, `Odometer ${o.endOdo!.toLocaleString("en-KE")} km (${(o.endOdo! - o.startOdo!).toLocaleString("en-KE")} km)`, o.back);
    // Older entries are signed; the last few days' wait for the head of department.
    if (o.back.getTime() < now - 21 * 86400_000) {
      const signed = new Date(o.back.getTime() + 20 * 3600_000);
      await t`UPDATE trips SET signed_off_by = ${priest}, signed_off_at = ${signed} WHERE id = ${r.id}`;
      await ev("completed", "signed_off", priest, null, signed);
    }
    return r.id;
  }
  const fuel = (vehicle: string, unit: string, when: Date, litres: number, perLitre: number, odometer: number, station: string, by: string,
    o: { full?: boolean; trip?: string; driver?: string | null; ref?: string } = {}) =>
    t`INSERT INTO fuel_entries (tenant_id, vehicle_id, org_unit_id, filled_at, litres, amount_minor, odometer, full_tank, station, receipt_ref,
                                payment_method, trip_id, driver_id, created_by)
      VALUES (${T1}, ${vehicle}, ${unit}, ${when}, ${litres}, ${Math.round(litres * perLitre * 100)}, ${odometer}, ${o.full ?? true}, ${station},
              ${o.ref ?? `DEMO${Math.round(odometer / 7)}`}, 'mpesa', ${o.trip ?? null}, ${o.driver ?? null}, ${by})`;
  const service = (vehicle: string, unit: string, days: number, odometer: number, kind: string, garage: string, desc: string, cost: number, by: string,
    due: { km?: number; date?: string } = {}) =>
    t`INSERT INTO service_records (tenant_id, vehicle_id, org_unit_id, service_date, odometer, kind, garage, description, cost_minor, invoice_ref,
                                   next_due_date, next_due_km, created_by)
      VALUES (${T1}, ${vehicle}, ${unit}, ${dateOf(days)}, ${odometer}, ${kind}, ${garage}, ${desc}, ${cost * 100}, ${`DEMO-INV-${odometer}`},
              ${due.date ?? null}, ${due.km ?? null}, ${by})`;

  // Hilux, St. Joseph: a routine service, six completed trips with fills between, one suspicious fill.
  const D = 167.5; // demo diesel price per litre
  let odo = 118_400;
  await service(hilux, u1.stJoseph, -75, odo, "routine_service", "Demo Motors Murang'a", "Oil, oil filter, air filter, brake check.", 14_500, fleetSJ,
    { km: odo + 5000, date: dateOf(-75 + 182) });
  await fuel(hilux, u1.stJoseph, at(-74, "09:10"), 62, D, odo + 15, "Rubis Murang'a (demo)", fleetSJ, { driver: samuel });
  odo += 15;
  const hiluxTrips: [string, string, number, number][] = [
    ["Kambi Outstation", "Mass and sick calls", 3, 64], ["Thika", "Parish council supplies", 2, 142], ["Nairobi, Catholic Secretariat", "Meeting at the Secretariat", 1, 196],
    ["Mlimani Outstation", "Confirmation preparation", 4, 58], ["Sagana", "Funeral Mass", 4, 88], ["Kenol", "Youth retreat transport", 4, 71],
  ];
  for (const [i, [dest, purpose, pax, km]] of hiluxTrips.entries()) {
    const day = -66 + i * 10;
    const start = odo + 3;
    const id = await trip({ vehicle: hilux, unit: u1.stJoseph, driver: samuel, dest, purpose, pax, out: at(day, "08:00"), back: at(day, "17:30"),
      to: "completed", startOdo: start, endOdo: start + km });
    odo = start + km;
    // Fill to full after each trip; the fourth fill is far off the usual consumption (flagged for a look).
    const litres = i === 3 ? Math.round(km / 3.2) : Math.round((km + 3) / 9.6 * 10) / 10;
    await fuel(hilux, u1.stJoseph, at(day, "18:15"), litres, D, odo + 2, i % 2 ? "Total Kenol (demo)" : "Rubis Murang'a (demo)", fleetSJ, { trip: id, driver: samuel });
    odo += 2;
  }
  await service(hilux, u1.stJoseph, -12, odo + 4, "repair", "Demo Panel Beaters", "Tailgate and rear bumper repaired (insurance claim).", 0, fleetSJ);
  odo += 4;
  // On the road now, approved for tomorrow, awaiting approval, rejected, cancelled.
  await trip({ vehicle: hilux, unit: u1.stJoseph, driver: samuel, dest: "Murang'a Level 5 Hospital", purpose: "Hospital chaplaincy visits", pax: 2,
    out: new Date(now - 2 * 3600_000), back: new Date(now + 5 * 3600_000), to: "in_progress", startOdo: odo + 1 });
  await trip({ vehicle: hilux, unit: u1.stJoseph, driver: samuel, dest: "Kambi Outstation", purpose: "Sunday Mass", pax: 3, out: at(2, "07:00"), back: at(2, "13:00"), to: "approved" });
  await trip({ vehicle: hilux, unit: u1.stJoseph, driver: samuel, dest: "Nyeri, Mathari", purpose: "Deanery meeting", pax: 2, out: at(5, "07:30"), back: at(5, "18:00"), to: "requested" });
  await trip({ vehicle: hilux, unit: u1.stJoseph, driver: samuel, dest: "Mombasa", purpose: "Choir trip", pax: 4, out: at(-30, "06:00"), back: at(-27, "20:00"),
    to: "rejected", note: "Too far for the double cab; hire a bus through the parish council." });
  await trip({ vehicle: hilux, unit: u1.stJoseph, driver: null, dest: "Thika", purpose: "Collect hymn books", pax: 0, out: at(-20, "09:00"), back: at(-20, "12:00"),
    to: "cancelled", note: "Books delivered by the supplier." });

  // Motorcycle, Kambi: catechist's rounds.
  if (gitau) {
    let b = 21_300;
    await service(bike, u1.kambi, -60, b, "routine_service", "Demo Moto Kambi", "Oil change, chain adjusted.", 1_800, fleetSJ, { km: b + 3000 });
    for (let i = 0; i < 4; i++) {
      const day = -50 + i * 12, start = b + 2, km = 38 + i * 6;
      const id = await trip({ vehicle: bike, unit: u1.kambi, driver: gitau, dest: "Kambi villages", purpose: "Catechism classes and home visits", pax: 0,
        out: at(day, "09:00"), back: at(day, "15:00"), to: "completed", startOdo: start, endOdo: start + km });
      b = start + km;
      await fuel(bike, u1.kambi, at(day, "15:30"), Math.round((km + 2) / 38 * 10) / 10, 181, b + 1, "Kambi Shell (demo)", fleetSJ, { trip: id, driver: gitau });
      b += 1;
    }
  }

  // Prado (Curia) and Hiace (Holy Family): fuel and service history, inspection for the commercial Hiace.
  let p = 96_200;
  await service(prado, u1.dio, -150, p, "routine_service", "Demo Toyota Kenya", "10,000 km service.", 38_000, fleet, { km: p + 10000, date: dateOf(-150 + 365) });
  for (let i = 0; i < 4; i++) { p += 420 + i * 30; await fuel(prado, u1.dio, at(-120 + i * 25, "10:00"), Math.round((420 + i * 30) / 8.4), D, p, "Rubis Murang'a (demo)", fleet, { driver: daniel }); }
  let h = 61_800;
  await service(hiace, u1.holyFamily, -200, h, "routine_service", "Demo Motors Kangema", "Service and brake pads.", 21_000, fleet, { km: h + 5000 });
  for (let i = 0; i < 4; i++) { h += 560; await fuel(hiace, u1.holyFamily, at(-150 + i * 30, "11:00"), Math.round(560 / 9.1), D, h, "Kangema Total (demo)", fleet); }
  await t`INSERT INTO vehicle_compliance (tenant_id, vehicle_id, kind, reference, issuer, issued_on, expires_on, created_by)
          VALUES (${T1}, ${hiace}, 'ntsa_inspection', 'DEMO-INSP-22841', 'NTSA Murang''a inspection centre (demo)', ${dateOf(-345)}, ${dateOf(20)}, ${fleet})`;
  await t`INSERT INTO vehicle_compliance (tenant_id, vehicle_id, kind, reference, issuer, issued_on, expires_on, created_by)
          VALUES (${T1}, ${prado}, 'county_permit', 'DEMO-MCG-PARK-0091', 'Murang''a County (demo)', ${dateOf(-100)}, ${dateOf(265)}, ${fleet})`;
}
