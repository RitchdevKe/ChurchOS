import type { Tx } from "@/lib/db";
import { scopeFor, type Principal } from "@/lib/rbac/authz";
import { coverState, type CoverState } from "@/lib/fleet/catalog";

/** Today's date (YYYY-MM-DD) in the tenant's time zone. */
export function todayIn(tz: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export type VehicleRow = {
  id: string; registration_no: string; make: string; model: string; body_type: string | null; colour: string | null;
  chassis_no: string | null; engine_no: string | null; engine_cc: number | null; fuel_type: string | null; seats: number | null;
  usage_class: string; year_of_manufacture: number; purchase_date: string | null; purchase_value_minor: string | null;
  supplier: string | null; party_id: string | null; status: string; disposed_on: string | null; notes: string | null; tracker_device_id: string | null;
  legal_owner_id: string | null; legal_owner: string | null; financial_entity_id: string | null; financial_entity: string | null;
  custodian_unit_id: string | null; custodian_unit: string | null; custodian_person_id: string | null; custodian_person: string | null;
  custody_since: string | null;
  holder_kind: "unit" | "institution" | "association" | "unallocated" | null; custodian_institution_id: string | null; custodian_institution: string | null;
  custodian_association_id: string | null; custodian_association: string | null;
  unallocated_reason: string | null;
  valuation_minor: string | null; valuation_date: string | null; valuation_method: string | null;
  policy_id: string | null; insurer: string | null; policy_number: string | null; cover_type: string | null;
  policy_start: string | null; policy_end: string | null; sum_insured_minor: string | null; total_premium_minor: string | null;
  ever_insured: boolean; open_claims: number;
  lat: string | null; lng: string | null; speed_kph: string | null; ignition: boolean | null; position_at: Date | null;
  cover: CoverState;
};

/**
 * Vehicles the principal may see with `permission`, scoped by the CURRENT
 * custodian unit. Positions are included only where the principal also
 * holds fleet.tracking.view for that unit (location is personal data).
 */
export async function loadVehicles(tx: Tx, p: Principal, today: string, opts: { id?: string; permission?: string } = {}): Promise<VehicleRow[]> {
  const scope = scopeFor(p, opts.permission ?? "fleet.vehicle.view");
  if (scope !== "all" && scope.size === 0) return [];
  const all = scope === "all";
  const units = all ? [] : [...scope];
  const rows = await tx<Omit<VehicleRow, "cover">[]>`
    SELECT v.id, v.registration_no, v.make, v.model, v.body_type, v.colour, v.chassis_no, v.engine_no, v.engine_cc, v.fuel_type,
           v.seats, v.usage_class, v.year_of_manufacture, v.purchase_date::text, v.purchase_value_minor::text, v.supplier, v.party_id,
           v.status, v.disposed_on::text, v.notes, v.tracker_device_id,
           v.legal_owner_id, le.name AS legal_owner, v.financial_entity_id, fe.name AS financial_entity,
           c.org_unit_id AS custodian_unit_id, ou.name AS custodian_unit, c.person_id AS custodian_person_id,
           trim(coalesce(pe.title || ' ', '') || pe.full_name) AS custodian_person, c.valid_from::text AS custody_since,
           c.holder_kind, c.institution_id AS custodian_institution_id, ins.name AS custodian_institution, c.unallocated_reason,
           c.association_id AS custodian_association_id, asc_.name AS custodian_association,
           val.value_minor::text AS valuation_minor, val.valuation_date::text AS valuation_date, val.method AS valuation_method,
           pol.id AS policy_id, pol.insurer, pol.policy_number, pol.cover_type, pol.start_date::text AS policy_start,
           pol.end_date::text AS policy_end, pol.sum_insured_minor::text, pol.total_premium_minor::text,
           EXISTS (SELECT 1 FROM insurance_policies x WHERE x.vehicle_id = v.id AND x.status = 'in_force') AS ever_insured,
           (SELECT count(*)::int FROM insurance_claims k WHERE k.vehicle_id = v.id
              AND k.status NOT IN ('settled','rejected','withdrawn')) AS open_claims,
           pos.lat::text, pos.lng::text, pos.speed_kph::text, pos.ignition, pos.recorded_at AS position_at
      FROM vehicles v
      LEFT JOIN legal_entities le ON le.id = v.legal_owner_id
      LEFT JOIN financial_entities fe ON fe.id = v.financial_entity_id
      LEFT JOIN LATERAL (SELECT * FROM vehicle_custodians vc WHERE vc.vehicle_id = v.id AND vc.valid_from <= ${today}::date
                           AND (vc.valid_to IS NULL OR vc.valid_to > ${today}::date) LIMIT 1) c ON true
      LEFT JOIN org_units ou ON ou.id = c.org_unit_id
      LEFT JOIN persons pe ON pe.id = c.person_id
      LEFT JOIN institutions ins ON ins.id = c.institution_id
      LEFT JOIN associations asc_ ON asc_.id = c.association_id
      LEFT JOIN LATERAL (SELECT * FROM vehicle_valuations vv WHERE vv.vehicle_id = v.id AND vv.valuation_date <= ${today}::date
                           ORDER BY vv.valuation_date DESC, vv.created_at DESC LIMIT 1) val ON true
      LEFT JOIN LATERAL (SELECT * FROM insurance_policies ip WHERE ip.vehicle_id = v.id AND ip.status = 'in_force'
                           AND ip.start_date <= ${today}::date AND ip.end_date >= ${today}::date
                           ORDER BY ip.end_date DESC LIMIT 1) pol ON true
      LEFT JOIN LATERAL (SELECT * FROM vehicle_positions vp WHERE vp.vehicle_id = v.id
                           ORDER BY vp.recorded_at DESC LIMIT 1) pos ON true
     WHERE (${all} OR c.org_unit_id = ANY(${units}::uuid[]))
       AND (${opts.id ?? null}::uuid IS NULL OR v.id = ${opts.id ?? null}::uuid)
     ORDER BY v.registration_no`;

  const track = scopeFor(p, "fleet.tracking.view");
  return rows.map((r) => {
    const canTrack = track === "all" || (!!r.custodian_unit_id && track.has(r.custodian_unit_id));
    const pos = canTrack ? {} : { lat: null, lng: null, speed_kph: null, ignition: null, position_at: null };
    return {
      ...r, ...pos,
      cover: coverState(today, r.policy_end ? { end_date: r.policy_end } : null, r.ever_insured),
    };
  });
}

/** Org units a vehicle can be placed with (custody), for forms. */
export async function custodyUnits(tx: Tx) {
  return tx<{ id: string; name: string; kind: string }[]>`
    SELECT id, name, kind FROM org_units WHERE status = 'active' AND kind IN ('diocese','secretariat','department','deanery','parish','presbytery','outstation','project')
     ORDER BY CASE kind WHEN 'diocese' THEN 0 WHEN 'department' THEN 1 WHEN 'deanery' THEN 2 WHEN 'parish' THEN 3 ELSE 4 END, name`;
}

export async function personsList(tx: Tx) {
  return tx<{ id: string; name: string }[]>`
    SELECT id, trim(coalesce(title || ' ', '') || full_name) AS name FROM persons WHERE status = 'active' ORDER BY full_name`;
}

/** Associations a vehicle can be placed with, for forms. */
export async function custodyAssociations(tx: Tx) {
  return tx<{ id: string; name: string; unit: string }[]>`
    SELECT a.id, a.name, o.name AS unit FROM associations a JOIN org_units o ON o.id = a.org_unit_id
     WHERE a.status <> 'dissolved' ORDER BY a.name`;
}

/** Institutions a vehicle can be placed with, for forms. */
export async function custodyInstitutions(tx: Tx) {
  return tx<{ id: string; name: string; unit: string }[]>`
    SELECT i.id, i.name, o.name AS unit FROM institutions i JOIN org_units o ON o.id = i.reporting_org_unit_id
     WHERE i.status <> 'closed' ORDER BY i.name`;
}
