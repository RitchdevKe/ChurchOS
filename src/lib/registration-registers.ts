import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/actions-util";

export const PARTNER_KINDS = {
  supplier: "Supplier or dealer", insurer: "Insurer", garage: "Garage", fuel_station: "Fuel station", school: "School, college or seminary",
  health_provider: "Hospital or medical provider", tenant: "Tenant or landlord", donor: "Donor",
} as const;
export type PartnerKind = keyof typeof PARTNER_KINDS;
export const isPartnerKind = (k: string): k is PartnerKind => Object.hasOwn(PARTNER_KINDS, k);

/** Every place a record names an outside organisation. Must match the triggers in migration 0027. `kinds: null` = any but donors. */
export const PARTY_USES = {
  insurance_policies: { column: "insurer", label: "Insurance policies", kinds: ["insurer"], view: "fleet.insurance.view" },
  fuel_entries: { column: "station", label: "Fuel records", kinds: ["fuel_station"], view: "fleet.upkeep.view" },
  service_records: { column: "garage", label: "Servicing and repairs", kinds: ["garage"], view: "fleet.upkeep.view" },
  vehicles: { column: "supplier", label: "Vehicle dealers", kinds: ["supplier"], view: "fleet.vehicle.view" },
  property_leases: { column: "counterparty", label: "Property leases", kinds: ["tenant"], view: "assets.register.view" },
  study_programmes: { column: "institution_name", label: "Studies", kinds: ["school"], view: "welfare.study.view" },
  medical_schemes: { column: "provider", label: "Medical schemes", kinds: ["insurer", "health_provider"], view: "welfare.health.view" },
  welfare_expenses: { column: "payee", label: "Welfare payees", kinds: null, view: "welfare.expense.create" },
} as const satisfies Record<string, { column: string; label: string; kinds: readonly PartnerKind[] | null; view: string }>;
export type PartyUse = keyof typeof PARTY_USES;

/** Registered organisations that fit a use, for a dropdown. */
export async function partyOptions(tx: Tx, use: PartyUse) {
  const kinds = PARTY_USES[use].kinds;
  return tx<{ id: string; name: string }[]>`
    SELECT r.id, coalesce(le.name, pe.full_name) AS name
      FROM registrations r
      LEFT JOIN legal_entities le ON r.kind = 'legal_entity' AND le.id = r.record_id
      LEFT JOIN persons pe ON r.kind = 'person' AND pe.id = r.record_id
     WHERE r.status = 'active' AND r.kind IN ('legal_entity', 'person')
       AND EXISTS (SELECT 1 FROM registration_partners p WHERE r.record_id IN (p.person_id, p.legal_entity_id)
                     AND p.kind <> 'donor' AND (${kinds === null} OR p.kind = ANY(${[...(kinds ?? [])]}::text[])))
     ORDER BY 2`;
}

/** The chosen organisation, checked for this use. For a welfare payee, "self" pays back the person the bill is for. */
export async function chosenParty(tx: Tx, use: PartyUse, value: string, personId?: string) {
  if (value === "self" && personId && PARTY_USES[use].kinds === null) {
    const [r] = await tx<{ id: string; name: string }[]>`
      SELECT r.id, p.full_name AS name FROM registrations r JOIN persons p ON p.id = r.record_id WHERE r.kind = 'person' AND r.record_id = ${personId}`;
    if (r) return r;
  }
  const party = REGISTRATION_ID.test(value) ? (await partyOptions(tx, use)).find((x) => x.id === value) : undefined;
  if (!party) throw new UserError("Choose a registered organisation from the list. If it is missing, register it under Outside organisations first.");
  return party;
}

/** Names typed before linking existed, grouped, for the traceability screen. */
export async function typedNames(tx: Tx, uses: PartyUse[] = Object.keys(PARTY_USES) as PartyUse[]) {
  const out: { use: PartyUse; name: string; n: number }[] = [];
  for (const use of uses) {
    const col = tx(PARTY_USES[use].column);
    out.push(...await tx<{ use: PartyUse; name: string; n: number }[]>`
      SELECT ${use}::text AS use, ${col} AS name, count(*)::int AS n FROM ${tx(use)} WHERE party_id IS NULL AND ${col} IS NOT NULL GROUP BY ${col} ORDER BY ${col}`);
  }
  return out;
}

export function partnerSubjects(tx: Tx) {
  return tx<{ id: string; record_id: string; kind: "person" | "legal_entity"; name: string;
    owner_org_unit_id: string; unit: string; status: string }[]>`
    SELECT r.id, r.record_id, r.kind, coalesce(p.full_name, le.name) AS name,
           r.owner_org_unit_id, o.name AS unit, r.status
      FROM registrations r
      JOIN org_units o ON o.id = r.owner_org_unit_id
      LEFT JOIN persons p ON r.kind = 'person' AND p.id = r.record_id
      LEFT JOIN legal_entities le ON r.kind = 'legal_entity' AND le.id = r.record_id
     WHERE coalesce(p.full_name, le.name) IS NOT NULL
     ORDER BY name, r.number`;
}

export const REGISTRATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
