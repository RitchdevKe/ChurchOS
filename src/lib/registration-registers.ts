import type { Tx } from "@/lib/db";

export type PartnerKind = "supplier" | "donor";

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
