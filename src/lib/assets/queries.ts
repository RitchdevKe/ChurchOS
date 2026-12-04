import type { Tx } from "@/lib/db";
import { scopeFor, type Principal } from "@/lib/rbac/authz";
import type { InstitutionKind } from "@/lib/assets/catalog";

function scope(p: Principal, permission = "assets.register.view") {
  const s = scopeFor(p, permission);
  return { all: s === "all", units: s === "all" ? [] : [...s], none: s !== "all" && s.size === 0 };
}

export type PropertyRow = {
  id: string; code: string; name: string; use_type: string; title_status: string; title_number: string | null; lease_expiry: string | null;
  county: string; sub_county: string | null; location: string | null; lat: string | null; lng: string | null; area: string | null; area_unit: string | null;
  legal_owner_id: string | null; legal_owner: string | null; financial_entity_id: string | null; financial_entity: string | null;
  custodian_org_unit_id: string; custodian: string; acquisition: string | null; acquired_on: string | null; acquisition_cost_minor: string | null;
  encumbrances: string | null; status: string; disposed_on: string | null; notes: string | null;
  value_minor: string | null; valuation_date: string | null; active_leases: number; annual_rent_minor: string | null;
  institutions: number; expired_docs: number; next_expiry: string | null; has_title_doc: boolean;
};

export async function loadProperties(tx: Tx, p: Principal, today: string, opts: { id?: string; permission?: string } = {}): Promise<PropertyRow[]> {
  const s = scope(p, opts.permission);
  if (s.none) return [];
  return tx<PropertyRow[]>`
    SELECT pr.id, pr.code, pr.name, pr.use_type, pr.title_status, pr.title_number, pr.lease_expiry::text, pr.county, pr.sub_county, pr.location,
           pr.lat::text, pr.lng::text, pr.area::text, pr.area_unit, pr.legal_owner_id, le.name AS legal_owner, pr.financial_entity_id,
           fe.name AS financial_entity, pr.custodian_org_unit_id, ou.name AS custodian, pr.acquisition, pr.acquired_on::text,
           pr.acquisition_cost_minor::text, pr.encumbrances, pr.status, pr.disposed_on::text, pr.notes,
           val.value_minor::text, val.valuation_date::text,
           (SELECT count(*)::int FROM property_leases l WHERE l.property_id = pr.id AND l.status = 'active'
              AND l.direction = 'let_out' AND (l.end_date IS NULL OR l.end_date >= ${today}::date)) AS active_leases,
           (SELECT sum(l.rent_minor * CASE l.rent_frequency WHEN 'monthly' THEN 12 WHEN 'quarterly' THEN 4 ELSE 1 END)::text
              FROM property_leases l WHERE l.property_id = pr.id AND l.status = 'active' AND l.direction = 'let_out'
               AND (l.end_date IS NULL OR l.end_date >= ${today}::date)) AS annual_rent_minor,
           (SELECT count(*)::int FROM institutions i WHERE i.property_id = pr.id AND i.status <> 'closed') AS institutions,
           (SELECT count(*)::int FROM asset_documents d WHERE d.property_id = pr.id AND d.superseded_by IS NULL
              AND d.expires_on < ${today}::date) AS expired_docs,
           (SELECT min(d.expires_on)::text FROM asset_documents d WHERE d.property_id = pr.id AND d.superseded_by IS NULL
              AND d.expires_on >= ${today}::date) AS next_expiry,
           EXISTS (SELECT 1 FROM asset_documents d WHERE d.property_id = pr.id AND d.doc_type IN ('title_deed','certificate_of_lease')) AS has_title_doc
      FROM properties pr
      JOIN org_units ou ON ou.id = pr.custodian_org_unit_id
      LEFT JOIN legal_entities le ON le.id = pr.legal_owner_id
      LEFT JOIN financial_entities fe ON fe.id = pr.financial_entity_id
      LEFT JOIN LATERAL (SELECT value_minor, valuation_date FROM property_valuations v WHERE v.property_id = pr.id
                           AND v.valuation_date <= ${today}::date ORDER BY v.valuation_date DESC, v.created_at DESC LIMIT 1) val ON true
     WHERE (${s.all} OR pr.custodian_org_unit_id = ANY(${s.units}::uuid[]))
       AND (${opts.id ?? null}::uuid IS NULL OR pr.id = ${opts.id ?? null}::uuid)
     ORDER BY pr.name`;
}

export type InstitutionRow = {
  id: string; kind: InstitutionKind; category: string; code: string; name: string; ownership: string;
  owner_legal_entity_id: string | null; owner: string | null; sponsor_legal_entity_id: string | null; sponsor: string | null; operator_name: string | null;
  owner_name: string | null; sponsor_name: string | null;
  reporting_org_unit_id: string; reporting_unit: string; property_id: string | null; property: string | null;
  registration_number: string | null; regulator: string | null; county: string; location: string | null; lat: string | null; lng: string | null;
  head_title: string | null; head_name: string | null; phone: string | null; email: string | null; established_year: number | null; status: string;
  gender: string | null; boarding: string | null; curriculum: string | null; keph_level: number | null; beds: number | null; sha_status: string | null;
  notes: string | null; latest_period: string | null; headline: string | null; expired_docs: number; next_expiry: string | null; docs: number;
};

export async function loadInstitutions(tx: Tx, p: Principal, opts: { kind?: InstitutionKind; id?: string; today: string; permission?: string }): Promise<InstitutionRow[]> {
  const s = scope(p, opts.permission);
  if (s.none) return [];
  return tx<InstitutionRow[]>`
    SELECT i.id, i.kind, i.category, i.code, i.name, i.ownership, i.owner_legal_entity_id, coalesce(ol.name, i.owner_name) AS owner,
           i.sponsor_legal_entity_id, coalesce(sl.name, i.sponsor_name) AS sponsor, i.operator_name, i.owner_name, i.sponsor_name,
           i.reporting_org_unit_id, ou.name AS reporting_unit, i.property_id, pr.name AS property, i.registration_number, i.regulator,
           i.county, i.location, i.lat::text, i.lng::text, i.head_title, i.head_name, i.phone, i.email, i.established_year, i.status,
           i.gender, i.boarding, i.curriculum, i.keph_level, i.beds, i.sha_status, i.notes,
           ind.period AS latest_period, ind.value::text AS headline,
           (SELECT count(*)::int FROM asset_documents d WHERE d.institution_id = i.id AND d.superseded_by IS NULL
              AND d.expires_on < ${opts.today}::date) AS expired_docs,
           (SELECT min(d.expires_on)::text FROM asset_documents d WHERE d.institution_id = i.id AND d.superseded_by IS NULL
              AND d.expires_on >= ${opts.today}::date) AS next_expiry,
           (SELECT count(*)::int FROM asset_documents d WHERE d.institution_id = i.id AND d.superseded_by IS NULL) AS docs
      FROM institutions i
      JOIN org_units ou ON ou.id = i.reporting_org_unit_id
      LEFT JOIN legal_entities ol ON ol.id = i.owner_legal_entity_id
      LEFT JOIN legal_entities sl ON sl.id = i.sponsor_legal_entity_id
      LEFT JOIN properties pr ON pr.id = i.property_id
      LEFT JOIN LATERAL (SELECT period, value FROM institution_indicators x WHERE x.institution_id = i.id
                           AND x.metric = CASE i.kind WHEN 'school' THEN 'enrolment_total' WHEN 'health' THEN 'outpatient_visits' ELSE 'residents' END
                           ORDER BY x.period DESC LIMIT 1) ind ON true
     WHERE (${s.all} OR i.reporting_org_unit_id = ANY(${s.units}::uuid[]))
       AND (${opts.kind ?? null}::text IS NULL OR i.kind = ${opts.kind ?? null}::text)
       AND (${opts.id ?? null}::uuid IS NULL OR i.id = ${opts.id ?? null}::uuid)
     ORDER BY i.name`;
}

export type DocRow = {
  id: string; property_id: string | null; institution_id: string | null; subject: string; subject_kind: string; doc_type: string;
  reference_no: string | null; issuer: string | null; issued_on: string | null; expires_on: string | null; amount_minor: string | null;
  custody: string | null; notes: string | null; superseded_by: string | null; created_at: Date; by: string | null;
};

/** Documents for the given properties and institutions (current ones unless `history`). */
export async function loadDocuments(tx: Tx, ids: { properties?: string[]; institutions?: string[] }, history = false): Promise<DocRow[]> {
  return tx<DocRow[]>`
    SELECT d.id, d.property_id, d.institution_id, coalesce(pr.name, i.name) AS subject, coalesce(i.kind, 'property') AS subject_kind,
           d.doc_type, d.reference_no, d.issuer, d.issued_on::text, d.expires_on::text, d.amount_minor::text, d.custody, d.notes,
           d.superseded_by, d.created_at, u.display_name AS by
      FROM asset_documents d
      LEFT JOIN properties pr ON pr.id = d.property_id
      LEFT JOIN institutions i ON i.id = d.institution_id
      LEFT JOIN users u ON u.id = d.created_by
     WHERE (d.property_id = ANY(${ids.properties ?? []}::uuid[]) OR d.institution_id = ANY(${ids.institutions ?? []}::uuid[]))
       AND (${history} OR d.superseded_by IS NULL)
     ORDER BY d.expires_on NULLS LAST, d.created_at DESC`;
}

export async function formLists(tx: Tx) {
  const [units, owners, entities] = await Promise.all([
    tx<{ id: string; name: string }[]>`SELECT id, name FROM org_units WHERE status = 'active'
      AND kind IN ('diocese','department','deanery','parish','outstation','project') ORDER BY name`,
    tx<{ id: string; name: string }[]>`SELECT id, name FROM legal_entities WHERE status = 'active' ORDER BY name`,
    tx<{ id: string; name: string }[]>`SELECT id, name FROM financial_entities WHERE status = 'active' ORDER BY name`,
  ]);
  return { units, owners, entities };
}
