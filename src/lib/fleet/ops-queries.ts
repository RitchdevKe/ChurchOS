import type { Tx } from "@/lib/db";
import { scopeFor, type Principal } from "@/lib/rbac/authz";

/** Units a permission covers, as SQL-ready values: `all` true, or the unit ids. */
function scope(p: Principal, permission: string) {
  const s = scopeFor(p, permission);
  return s === "all" ? { all: true, units: [] as string[], none: false } : { all: false, units: [...s], none: s.size === 0 };
}

/** The unit holding a vehicle on a date (custody is effective-dated). */
export async function custodianOn(tx: Tx, vehicleId: string, date: string) {
  const [r] = await tx<{ org_unit_id: string; code: string; name: string; holder_kind: string; unallocated_reason: string | null }[]>`
    SELECT c.org_unit_id, ou.code, ou.name, c.holder_kind, c.unallocated_reason FROM vehicle_custodians c JOIN org_units ou ON ou.id = c.org_unit_id
     WHERE c.vehicle_id = ${vehicleId} AND c.valid_from <= ${date}::date AND (c.valid_to IS NULL OR c.valid_to > ${date}::date)`;
  return r ?? null;
}

/** Latest odometer reading per vehicle: the highest on its last day, as services have a date but no time. */
export async function odometers(tx: Tx, vehicleIds: string[]) {
  if (!vehicleIds.length) return new Map<string, { reading: number; at: Date }>();
  const rows = await tx<{ vehicle_id: string; reading: number; at: Date }[]>`
    SELECT DISTINCT ON (vehicle_id) vehicle_id, reading, at FROM vehicle_odometer_readings
     WHERE vehicle_id = ANY(${vehicleIds}::uuid[]) ORDER BY vehicle_id, (at AT TIME ZONE 'Africa/Nairobi')::date DESC, reading DESC, at DESC`;
  return new Map(rows.map((r) => [r.vehicle_id, { reading: r.reading, at: r.at }]));
}

// ---------------------------------------------------------------------------
export type TripRow = {
  id: string; number: string; status: string; vehicle_id: string; registration_no: string; make: string; model: string;
  body_type: string | null; seats: number | null; usage_class: string; org_unit_id: string; unit: string;
  requesting_unit_id: string; requesting_unit: string; hod_decided_by: string | null; hod_decided_by_name: string | null;
  hod_decided_at: Date | null; hod_note: string | null;
  driver_id: string | null; driver: string | null; purpose: string; destination: string; passengers: number;
  depart_at: Date; return_at: Date; requested_by: string; requested_by_name: string | null; requested_at: Date;
  decided_by: string | null; decided_by_name: string | null; decided_at: Date | null; decision_note: string | null;
  started_at: Date | null; start_odometer: number | null; ended_at: Date | null; end_odometer: number | null;
  distance_km: number | null; completion_note: string | null; cancelled_at: Date | null;
  start_fuel: number | null; end_fuel: number | null;
  signed_off_by: string | null; signed_off_by_name: string | null; signed_off_at: Date | null; signoff_note: string | null;
};

/**
 * Trips in view: those of units in scope (the vehicle's or the asking department's), those this
 * person approves, and always their own requests. `mine` limits the list to their own.
 */
/** `from` and `to` are diocese calendar dates: the day the vehicle left, or is booked to leave. */
export async function listTrips(tx: Tx, p: Principal, opts: { status?: string[]; id?: string; vehicleId?: string; from?: string; to?: string; limit?: number; mine?: boolean; unsigned?: boolean } = {}) {
  const s = opts.mine ? { all: false, units: [] as string[] } : scope(p, "fleet.trip.view");
  const hod = opts.mine ? { all: false, units: [] as string[] } : scope(p, "fleet.trip.verify");
  const transport = opts.mine ? { all: false, units: [] as string[] } : scope(p, "fleet.trip.approve");
  return tx<TripRow[]>`
    SELECT t.id, t.number, t.status, t.vehicle_id, v.registration_no, v.make, v.model, v.body_type, v.seats, v.usage_class,
           t.org_unit_id, ou.name AS unit, t.requesting_unit_id, qu.name AS requesting_unit, t.hod_decided_by, hu.display_name AS hod_decided_by_name,
           t.hod_decided_at, t.hod_note, t.driver_id, trim(coalesce(dp.title || ' ', '') || dp.full_name) AS driver,
           t.purpose, t.destination, t.passengers, t.depart_at, t.return_at, t.requested_by, ru.display_name AS requested_by_name,
           t.requested_at, t.decided_by, du.display_name AS decided_by_name, t.decided_at, t.decision_note, t.started_at, t.start_odometer,
           t.ended_at, t.end_odometer, t.distance_km, t.completion_note, t.cancelled_at,
           t.start_fuel, t.end_fuel, t.signed_off_by, su.display_name AS signed_off_by_name, t.signed_off_at, t.signoff_note
      FROM trips t JOIN vehicles v ON v.id = t.vehicle_id JOIN org_units ou ON ou.id = t.org_unit_id
      JOIN org_units qu ON qu.id = t.requesting_unit_id LEFT JOIN users hu ON hu.id = t.hod_decided_by
      LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN persons dp ON dp.id = d.person_id
      LEFT JOIN users ru ON ru.id = t.requested_by LEFT JOIN users du ON du.id = t.decided_by
      LEFT JOIN users su ON su.id = t.signed_off_by
     WHERE (t.requested_by = ${p.userId} OR ${s.all} OR ${hod.all} OR ${transport.all} OR t.org_unit_id = ANY(${s.units}::uuid[])
            OR t.requesting_unit_id = ANY(${[...s.units, ...hod.units]}::uuid[]) OR t.org_unit_id = ANY(${transport.units}::uuid[]))
       AND (${opts.status ?? null}::text[] IS NULL OR t.status = ANY(${opts.status ?? null}::text[]))
       AND (${opts.id ?? null}::uuid IS NULL OR t.id = ${opts.id ?? null}::uuid)
       AND (${opts.vehicleId ?? null}::uuid IS NULL OR t.vehicle_id = ${opts.vehicleId ?? null}::uuid)
       AND (${opts.from ?? null}::date IS NULL OR (coalesce(t.started_at, t.depart_at) AT TIME ZONE (SELECT timezone FROM tenant_settings WHERE tenant_id = app_tenant_id()))::date >= ${opts.from ?? null}::date)
       AND (${opts.to ?? null}::date IS NULL OR (coalesce(t.started_at, t.depart_at) AT TIME ZONE (SELECT timezone FROM tenant_settings WHERE tenant_id = app_tenant_id()))::date <= ${opts.to ?? null}::date)
       AND (${!opts.unsigned} OR (t.status = 'completed' AND t.end_fuel IS NOT NULL AND t.signed_off_at IS NULL))
     ORDER BY t.depart_at DESC LIMIT ${opts.limit ?? 200}`;
}

export async function tripEvents(tx: Tx, tripId: string) {
  return tx<{ from_status: string | null; to_status: string; note: string | null; by: string | null; at: Date }[]>`
    SELECT e.from_status, e.to_status, e.note, u.display_name AS by, e.occurred_at AS at
      FROM trip_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.trip_id = ${tripId} ORDER BY e.occurred_at, e.id`;
}

// ---------------------------------------------------------------------------
export type DriverRow = {
  id: string; person_id: string; name: string; org_unit_id: string; unit: string; phone: string | null; status: string;
  status_note: string | null; licence_id: string | null; licence_no: string | null; classes: string[] | null;
  issued_on: string | null; expires_on: string | null; verified_ref: string | null; trips_done: number; km_driven: number;
};

/** Drivers in scope with their current licence (latest expiry, not voided). */
export async function listDrivers(tx: Tx, p: Principal, opts: { id?: string; permission?: string } = {}) {
  const s = scope(p, opts.permission ?? "fleet.driver.view");
  if (s.none) return [] as DriverRow[];
  return tx<DriverRow[]>`
    SELECT d.id, d.person_id, trim(coalesce(pe.title || ' ', '') || pe.full_name) AS name, d.org_unit_id, ou.name AS unit, d.phone,
           d.status, d.status_note, l.id AS licence_id, l.licence_no, l.classes, l.issued_on::text, l.expires_on::text, l.verified_ref,
           (SELECT count(*)::int FROM trips t WHERE t.driver_id = d.id AND t.status = 'completed') AS trips_done,
           (SELECT coalesce(sum(t.distance_km), 0)::int FROM trips t WHERE t.driver_id = d.id AND t.status = 'completed') AS km_driven
      FROM drivers d JOIN persons pe ON pe.id = d.person_id JOIN org_units ou ON ou.id = d.org_unit_id
      LEFT JOIN LATERAL (SELECT * FROM driver_licences x WHERE x.driver_id = d.id AND x.voided_at IS NULL
                           ORDER BY x.expires_on DESC, x.created_at DESC LIMIT 1) l ON true
     WHERE (${s.all} OR d.org_unit_id = ANY(${s.units}::uuid[]))
       AND (${opts.id ?? null}::uuid IS NULL OR d.id = ${opts.id ?? null}::uuid)
     ORDER BY d.status = 'active' DESC, pe.full_name`;
}

export async function licenceHistory(tx: Tx, driverIds: string[]) {
  if (!driverIds.length) return [];
  return tx<{ id: string; driver_id: string; licence_no: string; classes: string[]; issued_on: string; expires_on: string; verified_ref: string | null;
    by: string | null; voided_at: Date | null; void_reason: string | null }[]>`
    SELECT l.id, l.driver_id, l.licence_no, l.classes, l.issued_on::text, l.expires_on::text, l.verified_ref, u.display_name AS by, l.voided_at, l.void_reason
      FROM driver_licences l LEFT JOIN users u ON u.id = l.created_by WHERE l.driver_id = ANY(${driverIds}::uuid[]) ORDER BY l.expires_on DESC, l.created_at DESC`;
}

// ---------------------------------------------------------------------------
export type FuelRow = {
  id: string; vehicle_id: string; registration_no: string; org_unit_id: string; unit: string; filled_at: Date; litres: string;
  amount_minor: string; odometer: number; full_tank: boolean; station: string; receipt_ref: string | null; payment_method: string;
  trip_id: string | null; trip_number: string | null; driver: string | null; notes: string | null; by: string | null;
  voided_at: Date | null; void_reason: string | null; voided_by_name: string | null;
};

export async function listFuel(tx: Tx, p: Principal, opts: { vehicleIds?: string[]; from?: string; to?: string; limit?: number } = {}) {
  const s = scope(p, "fleet.upkeep.view");
  if (s.none) return [] as FuelRow[];
  return tx<FuelRow[]>`
    SELECT f.id, f.vehicle_id, v.registration_no, f.org_unit_id, ou.name AS unit, f.filled_at, f.litres::text, f.amount_minor::text, f.odometer,
           f.full_tank, f.station, f.receipt_ref, f.payment_method, f.trip_id, t.number AS trip_number,
           trim(coalesce(dp.title || ' ', '') || dp.full_name) AS driver, f.notes, u.display_name AS by, f.voided_at, f.void_reason,
           vu.display_name AS voided_by_name
      FROM fuel_entries f JOIN vehicles v ON v.id = f.vehicle_id JOIN org_units ou ON ou.id = f.org_unit_id
      LEFT JOIN trips t ON t.id = f.trip_id LEFT JOIN drivers d ON d.id = f.driver_id LEFT JOIN persons dp ON dp.id = d.person_id
      LEFT JOIN users u ON u.id = f.created_by LEFT JOIN users vu ON vu.id = f.voided_by
     WHERE (${s.all} OR f.org_unit_id = ANY(${s.units}::uuid[]))
       AND (${opts.vehicleIds ?? null}::uuid[] IS NULL OR f.vehicle_id = ANY(${opts.vehicleIds ?? null}::uuid[]))
       AND (${opts.from ?? null}::date IS NULL OR f.filled_at >= ${opts.from ?? null}::date)
       AND (${opts.to ?? null}::date IS NULL OR f.filled_at < ${opts.to ?? null}::date + 1)
     ORDER BY f.filled_at DESC LIMIT ${opts.limit ?? 500}`;
}

export type ServiceRow = {
  id: string; vehicle_id: string; registration_no: string; org_unit_id: string; unit: string; service_date: string; odometer: number;
  kind: string; garage: string; description: string; cost_minor: string; invoice_ref: string | null; next_due_date: string | null;
  next_due_km: number | null; by: string | null; voided_at: Date | null; void_reason: string | null;
};

export async function listServices(tx: Tx, p: Principal, opts: { vehicleIds?: string[]; limit?: number } = {}) {
  const s = scope(p, "fleet.upkeep.view");
  if (s.none) return [] as ServiceRow[];
  return tx<ServiceRow[]>`
    SELECT r.id, r.vehicle_id, v.registration_no, r.org_unit_id, ou.name AS unit, r.service_date::text, r.odometer, r.kind, r.garage,
           r.description, r.cost_minor::text, r.invoice_ref, r.next_due_date::text, r.next_due_km, u.display_name AS by, r.voided_at, r.void_reason
      FROM service_records r JOIN vehicles v ON v.id = r.vehicle_id JOIN org_units ou ON ou.id = r.org_unit_id LEFT JOIN users u ON u.id = r.created_by
     WHERE (${s.all} OR r.org_unit_id = ANY(${s.units}::uuid[]))
       AND (${opts.vehicleIds ?? null}::uuid[] IS NULL OR r.vehicle_id = ANY(${opts.vehicleIds ?? null}::uuid[]))
     ORDER BY r.service_date DESC, r.created_at DESC LIMIT ${opts.limit ?? 300}`;
}

export type ComplianceRow = {
  id: string; vehicle_id: string; registration_no: string; kind: string; reference: string; issuer: string | null; issued_on: string;
  expires_on: string; notes: string | null; by: string | null; voided_at: Date | null; void_reason: string | null;
};

/** Inspection and licensing records for the given vehicles (visibility follows the vehicle). */
export async function listCompliance(tx: Tx, vehicleIds: string[]) {
  if (!vehicleIds.length) return [] as ComplianceRow[];
  return tx<ComplianceRow[]>`
    SELECT c.id, c.vehicle_id, v.registration_no, c.kind, c.reference, c.issuer, c.issued_on::text, c.expires_on::text, c.notes,
           u.display_name AS by, c.voided_at, c.void_reason
      FROM vehicle_compliance c JOIN vehicles v ON v.id = c.vehicle_id LEFT JOIN users u ON u.id = c.created_by
     WHERE c.vehicle_id = ANY(${vehicleIds}::uuid[]) ORDER BY c.expires_on DESC, c.created_at DESC`;
}

/** Latest valid (not voided) document of each kind per vehicle. */
export function latestCompliance(rows: ComplianceRow[]) {
  const out = new Map<string, ComplianceRow>();
  for (const r of rows) {
    if (r.voided_at) continue;
    const k = `${r.vehicle_id}|${r.kind}`;
    const cur = out.get(k);
    if (!cur || r.expires_on > cur.expires_on) out.set(k, r);
  }
  return out;
}
