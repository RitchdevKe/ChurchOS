import type { Tx } from "@/lib/db";
import { entityFilter, scopeFor, type Principal } from "@/lib/rbac/authz";

const unitsFor = (p: Principal, permission: string) => {
  const s = scopeFor(p, permission);
  return s === "all" ? null : [...s];
};

export type AssociationRow = {
  id: string; code: string; name: string; kind: string; level: string; org_unit_id: string; unit: string; chair: string | null;
  treasurer: string | null; chair_person_id: string | null; treasurer_person_id: string | null; phone: string | null; status: string;
  status_note: string | null; vehicles: number; open_leases: number;
};
export async function listAssociations(tx: Tx, p: Principal, today: string) {
  const units = unitsFor(p, "registration.association.view");
  return tx<AssociationRow[]>`
    SELECT a.id, a.code, a.name, a.kind, a.level, a.org_unit_id, o.name AS unit,
           trim(coalesce(c.title || ' ', '') || c.full_name) AS chair, trim(coalesce(t.title || ' ', '') || t.full_name) AS treasurer,
           a.chair_person_id, a.treasurer_person_id, a.phone, a.status, a.status_note,
           (SELECT count(*) FROM vehicle_custodians vc WHERE vc.association_id = a.id AND vc.valid_from <= ${today}::date
             AND (vc.valid_to IS NULL OR vc.valid_to > ${today}::date))::int AS vehicles,
           (SELECT count(*) FROM vehicle_leases l WHERE (l.lessor_association_id = a.id OR l.lessee_association_id = a.id)
             AND l.status IN ('requested','approved','active','returned'))::int AS open_leases
      FROM associations a JOIN org_units o ON o.id = a.org_unit_id
      LEFT JOIN persons c ON c.id = a.chair_person_id LEFT JOIN persons t ON t.id = a.treasurer_person_id
     WHERE (${units}::uuid[] IS NULL OR a.org_unit_id = ANY(${units}::uuid[]))
     ORDER BY (a.status = 'active') DESC, a.level, o.name, a.name`;
}

export type LeaseRow = {
  id: string; number: string; vehicle_id: string; registration_no: string; make: string; model: string; usage_class: string;
  direction: string; lessor_kind: string; lessor_unit: string | null; lessor_association: string | null; lessor_association_id: string | null;
  lessee_kind: string; lessee_association_id: string | null; lessee_association: string | null; lessee_unit: string | null;
  lessee_name: string | null; lessee_phone: string | null; org_unit_id: string; unit: string; purpose: string; start_at: Date; end_at: Date;
  rate_basis: string; rate_minor: string; deposit_minor: string; driver_provided: boolean; fuel_by: string; status: string;
  requested_by: string; requested_by_name: string; requested_at: Date; decided_by: string | null; decided_by_name: string | null;
  decided_at: Date | null; decision_note: string | null; handed_over_at: Date | null; handover_odometer: number | null;
  handover_note: string | null; returned_at: Date | null; return_odometer: number | null; return_note: string | null;
  distance_km: number | null; charge_units: string | null; charge_minor: string | null; extra_charges_minor: string | null;
  extra_charges_note: string | null; amount_due_minor: string; received_minor: string; closed_at: Date | null; cancelled_at: Date | null;
  journal_id: string | null; journal_number: string | null; posted_at: Date | null; books: string | null;
};

/**
 * Leases the principal may see: scope is the unit answering for the vehicle, or (for roles scoped to
 * books, such as accountants) the books that unit keeps.
 */
export async function listLeases(tx: Tx, p: Principal, o: { status?: string[]; id?: string; associationId?: string; limit?: number } = {}) {
  const f = entityFilter(p, "fleet.lease.view");
  return tx<LeaseRow[]>`
    SELECT l.id, l.number, l.vehicle_id, v.registration_no, v.make, v.model, v.usage_class, l.direction, l.lessor_kind,
           lu.name AS lessor_unit, la.name AS lessor_association, l.lessor_association_id, l.lessee_kind, l.lessee_association_id,
           ea.name AS lessee_association, eu.name AS lessee_unit, l.lessee_name, l.lessee_phone, l.org_unit_id, o.name AS unit,
           l.purpose, l.start_at, l.end_at, l.rate_basis, l.rate_minor::text, l.deposit_minor::text, l.driver_provided, l.fuel_by, l.status,
           l.requested_by, ru.display_name AS requested_by_name, l.requested_at, l.decided_by, du.display_name AS decided_by_name,
           l.decided_at, l.decision_note, l.handed_over_at, l.handover_odometer, l.handover_note, l.returned_at, l.return_odometer,
           l.return_note, l.distance_km, l.charge_units::text, l.charge_minor::text, l.extra_charges_minor::text, l.extra_charges_note,
           l.amount_due_minor::text, lease_received(l.id)::text AS received_minor, l.closed_at, l.cancelled_at,
           l.journal_id, jn.number AS journal_number, l.posted_at, bk.name AS books
      FROM vehicle_leases l
      LEFT JOIN journals jn ON jn.id = l.journal_id
      LEFT JOIN financial_entities bk ON bk.id = l.financial_entity_id
      JOIN vehicles v ON v.id = l.vehicle_id
      JOIN org_units o ON o.id = l.org_unit_id
      LEFT JOIN org_units lu ON lu.id = l.lessor_org_unit_id
      LEFT JOIN associations la ON la.id = l.lessor_association_id
      LEFT JOIN associations ea ON ea.id = l.lessee_association_id
      LEFT JOIN org_units eu ON eu.id = l.lessee_org_unit_id
      LEFT JOIN users ru ON ru.id = l.requested_by
      LEFT JOIN users du ON du.id = l.decided_by
     WHERE (${f.all} OR l.org_unit_id = ANY(${f.units}::uuid[])
            OR EXISTS (SELECT 1 FROM org_unit_financial_entities m WHERE m.org_unit_id = l.org_unit_id
                        AND (m.valid_to IS NULL OR m.valid_to > current_date) AND m.financial_entity_id = ANY(${f.entities}::uuid[])))
       AND (${o.status ?? null}::text[] IS NULL OR l.status = ANY(${o.status ?? null}::text[]))
       AND (${o.id ?? null}::uuid IS NULL OR l.id = ${o.id ?? null}::uuid)
       AND (${o.associationId ?? null}::uuid IS NULL OR l.lessor_association_id = ${o.associationId ?? null}::uuid
            OR l.lessee_association_id = ${o.associationId ?? null}::uuid)
     ORDER BY l.start_at DESC, l.number DESC
     LIMIT ${o.limit ?? 300}`;
}

export async function leaseEvents(tx: Tx, leaseId: string) {
  return tx<{ from_status: string | null; to_status: string; note: string | null; by: string | null; at: Date }[]>`
    SELECT e.from_status, e.to_status, e.note, u.display_name AS by, e.occurred_at AS at
      FROM vehicle_lease_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.lease_id = ${leaseId} ORDER BY e.occurred_at, e.id`;
}

export async function leaseReceipts(tx: Tx, leaseId: string) {
  return tx<{ id: string; kind: string; amount_minor: string; received_on: string; method: string; reference: string; by: string | null;
    voided_at: Date | null; void_reason: string | null }[]>`
    SELECT r.id, r.kind, r.amount_minor::text, r.received_on::text, r.method, r.reference, u.display_name AS by, r.voided_at, r.void_reason
      FROM vehicle_lease_receipts r LEFT JOIN users u ON u.id = r.created_by WHERE r.lease_id = ${leaseId} ORDER BY r.received_on, r.created_at`;
}

export type HeldVehicle = { id: string; registration_no: string; make: string; model: string; usage_class: string; holder_kind: string;
  org_unit_id: string; unit: string; association_id: string | null; association: string | null; status: string };

/** Vehicles held today by a unit or an association, within the principal's reach for a permission. */
export async function leasableVehicles(tx: Tx, p: Principal, today: string, permission = "fleet.lease.create") {
  const units = unitsFor(p, permission);
  return tx<HeldVehicle[]>`
    SELECT v.id, v.registration_no, v.make, v.model, v.usage_class, c.holder_kind, c.org_unit_id, o.name AS unit, c.association_id,
           a.name AS association, v.status
      FROM vehicles v
      JOIN vehicle_custodians c ON c.vehicle_id = v.id AND c.valid_from <= ${today}::date AND (c.valid_to IS NULL OR c.valid_to > ${today}::date)
      JOIN org_units o ON o.id = c.org_unit_id
      LEFT JOIN associations a ON a.id = c.association_id
     WHERE c.holder_kind IN ('unit','association') AND v.status = 'active'
       AND (${units}::uuid[] IS NULL OR c.org_unit_id = ANY(${units}::uuid[]))
     ORDER BY (c.holder_kind = 'association') DESC, v.registration_no`;
}
