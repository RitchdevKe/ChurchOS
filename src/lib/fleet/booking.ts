import type { Tx } from "@/lib/db";
import { can, scopeFor, type Principal } from "@/lib/rbac/authz";
import { COMPLIANCE_KINDS, REQUIRED_COMPLIANCE } from "@/lib/fleet/ops";

/**
 * Which vehicles a person may ask for, and whether each is free.
 *
 * A person may ask for vehicles held by units they request for, and for the shared pool: vehicles
 * a diocesan office, the secretariat or a department holds without a named custodian. A car given
 * to a named person, or held by another parish, a school or an association, is not offered.
 * ASSUMPTION: the Diocese has still to confirm that the diocesan pool is open to every requester.
 */
const POOL_KINDS = ["diocese", "department", "secretariat", "deanery"];

export type BookableVehicle = {
  id: string; registration_no: string; make: string; model: string; body_type: string | null; seats: number | null;
  unit_id: string; unit: string; free: boolean; why: string | null;
};

type Row = {
  id: string; registration_no: string; make: string; model: string; body_type: string | null; seats: number | null; usage_class: string;
  unit_id: string; unit: string; unit_kind: string; holder_kind: string; person_id: string | null;
  booked: boolean; leased: boolean; insured: boolean; documents: string[];
};

export async function bookableVehicles(tx: Tx, p: Principal, o: {
  depart: string; ret: string; departDay: string; returnDay: string; passengers: number; vehicleId?: string;
}): Promise<BookableVehicle[]> {
  const scope = scopeFor(p, "fleet.trip.create");
  if (scope !== "all" && scope.size === 0) return [];
  const rows = await tx<Row[]>`
    SELECT v.id, v.registration_no, v.make, v.model, v.body_type, v.seats, v.usage_class,
           c.org_unit_id AS unit_id, ou.name AS unit, ou.kind AS unit_kind, c.holder_kind, c.person_id,
           EXISTS (SELECT 1 FROM trips t WHERE t.vehicle_id = v.id AND t.status IN ('approved','in_progress')
                     AND tstzrange(t.depart_at, t.return_at) && tstzrange(${o.depart}::timestamptz, ${o.ret}::timestamptz)) AS booked,
           EXISTS (SELECT 1 FROM vehicle_leases l WHERE l.vehicle_id = v.id AND l.status IN ('approved','active')
                     AND tstzrange(l.start_at, l.end_at) && tstzrange(${o.depart}::timestamptz, ${o.ret}::timestamptz)) AS leased,
           EXISTS (SELECT 1 FROM insurance_policies i WHERE i.vehicle_id = v.id AND i.status = 'in_force'
                     AND i.start_date <= ${o.departDay}::date AND i.end_date >= ${o.returnDay}::date) AS insured,
           ARRAY(SELECT DISTINCT k.kind FROM vehicle_compliance k WHERE k.vehicle_id = v.id AND k.voided_at IS NULL
                    AND k.issued_on <= ${o.departDay}::date AND k.expires_on >= ${o.returnDay}::date) AS documents
      FROM vehicles v
      JOIN vehicle_custodians c ON c.vehicle_id = v.id AND c.valid_from <= ${o.departDay}::date
                               AND (c.valid_to IS NULL OR c.valid_to > ${o.departDay}::date)
      JOIN org_units ou ON ou.id = c.org_unit_id
     WHERE v.status = 'active' AND c.holder_kind <> 'unallocated'
       AND (${o.vehicleId ?? null}::uuid IS NULL OR v.id = ${o.vehicleId ?? null}::uuid)
     ORDER BY ou.name, v.registration_no`;
  return rows.filter((r) => {
    const mine = scope !== "all" && scope.has(r.unit_id);
    const pool = r.holder_kind === "unit" && !r.person_id && POOL_KINDS.includes(r.unit_kind);
    // A diocese-wide requester sees every vehicle a unit holds, except cars given to a named person.
    return mine || pool || (scope === "all" && r.holder_kind === "unit" && !r.person_id);
  }).map((r) => {
    const missing = (REQUIRED_COMPLIANCE[r.usage_class] ?? []).filter((k) => !r.documents.includes(k));
    const why = r.booked ? "Already booked then" : r.leased ? "Leased out then" : !r.insured ? "No insurance for those dates"
      : missing.length ? `Needs a valid ${COMPLIANCE_KINDS[missing[0]]}`
      : r.seats && o.passengers > r.seats - 1 ? `Seats ${r.seats - 1} besides the driver` : null;
    return { id: r.id, registration_no: r.registration_no, make: r.make, model: r.model, body_type: r.body_type, seats: r.seats,
      unit_id: r.unit_id, unit: r.unit, free: !why, why };
  });
}

/** Units a person may request for, nearest first in the list when there is only one. */
export async function requestUnits(tx: Tx, p: Principal) {
  const scope = scopeFor(p, "fleet.trip.create");
  if (scope !== "all" && scope.size === 0) return [];
  return tx<{ id: string; name: string; kind: string }[]>`
    SELECT id, name, kind FROM org_units
     WHERE status = 'active' AND kind <> 'scc' AND (${scope === "all"} OR id = ANY(${scope === "all" ? [] : [...scope]}::uuid[]))
     ORDER BY CASE kind WHEN 'diocese' THEN 0 WHEN 'secretariat' THEN 1 WHEN 'department' THEN 2 WHEN 'deanery' THEN 3 WHEN 'parish' THEN 4 ELSE 5 END, name`;
}

export type TripStage = "hod" | "transport";
export const STAGE_PERMISSION = { hod: "fleet.trip.verify", transport: "fleet.trip.approve" } as const;

/** Whether this person can sign a finished trip's workbook entry: the asking department's head, never the requester. */
export function canSignOff(p: Principal, t: { status: string; requested_by: string; requesting_unit_id: string; end_fuel: number | null; signed_off_at: Date | null }) {
  return t.status === "completed" && t.end_fuel != null && !t.signed_off_at && t.requested_by !== p.userId
    && can(p, STAGE_PERMISSION.hod, { orgUnitId: t.requesting_unit_id });
}

/** The decision this person can make on a trip now, if any. Nobody decides on their own request or twice. */
export function tripDecision(p: Principal, t: { status: string; requested_by: string; hod_decided_by: string | null;
  requesting_unit_id: string; org_unit_id: string }): TripStage | null {
  if (t.requested_by === p.userId) return null;
  if (t.status === "requested") return can(p, STAGE_PERMISSION.hod, { orgUnitId: t.requesting_unit_id }) ? "hod" : null;
  if (t.status === "hod_approved" && t.hod_decided_by !== p.userId)
    return can(p, STAGE_PERMISSION.transport, { orgUnitId: t.org_unit_id }) ? "transport" : null;
  return null;
}
