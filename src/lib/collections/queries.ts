import type { Tx } from "@/lib/db";
import { scopeFor, type Principal } from "@/lib/rbac/authz";

export type CaptureUnit = { id: string; name: string; code: string; kind: string; parent: string | null; entity_id: string | null; entity: string | null };

/** Parishes and outstations where this person may record collections, with the books they report to today. */
export async function captureUnits(tx: Tx, p: Principal, today: string, permission = "finance.collection.create"): Promise<CaptureUnit[]> {
  const scope = scopeFor(p, permission);
  const ids = scope === "all" ? null : [...scope];
  if (ids && ids.length === 0) return [];
  return tx<CaptureUnit[]>`
    SELECT u.id, u.name, u.code, u.kind, par.name AS parent, fe.id AS entity_id, fe.name AS entity
      FROM org_units u
      LEFT JOIN org_unit_relationships r ON r.child_id = u.id AND r.valid_from <= ${today}::date AND (r.valid_to IS NULL OR r.valid_to > ${today}::date)
      LEFT JOIN org_units par ON par.id = r.parent_id
      LEFT JOIN org_unit_financial_entities m ON m.org_unit_id = u.id AND m.valid_from <= ${today}::date AND (m.valid_to IS NULL OR m.valid_to > ${today}::date)
      LEFT JOIN financial_entities fe ON fe.id = m.financial_entity_id
     WHERE u.kind IN ('parish','outstation') AND u.status = 'active'
       AND (${ids}::uuid[] IS NULL OR u.id = ANY(${ids}::uuid[]))
     ORDER BY coalesce(par.name, u.name), u.kind DESC, u.name`;
}

/** The books a unit reports to on a date (effective-dated: a transferred outstation keeps its history). */
export async function entityForUnit(tx: Tx, unitId: string, date: string) {
  const [r] = await tx<{ id: string; name: string }[]>`
    SELECT fe.id, fe.name FROM org_unit_financial_entities m JOIN financial_entities fe ON fe.id = m.financial_entity_id
     WHERE m.org_unit_id = ${unitId} AND m.valid_from <= ${date}::date AND (m.valid_to IS NULL OR m.valid_to > ${date}::date)`;
  return r ?? null;
}

export type Category = { id: string; code: string; name: string; kind: string; fund_code: string | null; description: string | null; status: string; sort_order: number };
export const listCategories = (tx: Tx, all = false) => tx<Category[]>`
  SELECT id, code, name, kind, fund_code, description, status, sort_order FROM collection_categories
   WHERE ${all} OR status = 'active' ORDER BY sort_order, name`;

export type BatchRow = {
  id: string; client_ref: string; number: string | null; org_unit_id: string; unit: string; unit_code: string; unit_kind: string;
  financial_entity_id: string; entity: string; collection_date: string; service: string; counted_by: string | null; notes: string | null;
  status: string; total_minor: string; captured_offline: boolean; device_saved_at: Date | null; returned_note: string | null; deposit_ref: string | null;
  verification_note: string | null; journal_id: string | null; journal_number: string | null; created_by: string; created_by_name: string | null;
  submitted_by: string | null; submitted_by_name: string | null; verified_by_name: string | null; posted_by_name: string | null;
  created_at: Date; submitted_at: Date | null; verified_at: Date | null; posted_at: Date | null; lines: number;
};

/** Batches in this person's scope for `permission` (by the unit where they were collected). */
export async function listBatches(tx: Tx, p: Principal, permission: string, o: {
  status?: string[]; id?: string; unitId?: string; entityId?: string; from?: string; to?: string; mine?: string; limit?: number;
} = {}): Promise<BatchRow[]> {
  const scope = scopeFor(p, permission);
  const ids = scope === "all" ? null : [...scope];
  if (ids && ids.length === 0) return [];
  return tx<BatchRow[]>`
    SELECT b.id, b.client_ref, b.number, b.org_unit_id, u.name AS unit, u.code AS unit_code, u.kind AS unit_kind,
           b.financial_entity_id, fe.name AS entity, b.collection_date::text, b.service, b.counted_by, b.notes, b.status, b.total_minor::text,
           b.captured_offline, b.device_saved_at, b.returned_note, b.deposit_ref, b.verification_note, b.journal_id, j.number AS journal_number,
           b.created_by, cu.display_name AS created_by_name, b.submitted_by, su.display_name AS submitted_by_name,
           vu.display_name AS verified_by_name, pu.display_name AS posted_by_name,
           b.created_at, b.submitted_at, b.verified_at, b.posted_at,
           (SELECT count(*)::int FROM collection_lines l WHERE l.batch_id = b.id) AS lines
      FROM collection_batches b
      JOIN org_units u ON u.id = b.org_unit_id
      JOIN financial_entities fe ON fe.id = b.financial_entity_id
      LEFT JOIN journals j ON j.id = b.journal_id
      LEFT JOIN users cu ON cu.id = b.created_by LEFT JOIN users su ON su.id = b.submitted_by
      LEFT JOIN users vu ON vu.id = b.verified_by LEFT JOIN users pu ON pu.id = b.posted_by
     WHERE (${ids}::uuid[] IS NULL OR b.org_unit_id = ANY(${ids}::uuid[]))
       AND (${o.status ?? null}::text[] IS NULL OR b.status = ANY(${o.status ?? null}::text[]))
       AND (${o.id ?? null}::uuid IS NULL OR b.id = ${o.id ?? null}::uuid)
       AND (${o.unitId ?? null}::uuid IS NULL OR b.org_unit_id = ${o.unitId ?? null}::uuid)
       AND (${o.entityId ?? null}::uuid IS NULL OR b.financial_entity_id = ${o.entityId ?? null}::uuid)
       AND (${o.mine ?? null}::uuid IS NULL OR b.created_by = ${o.mine ?? null}::uuid)
       AND (${o.from ?? null}::date IS NULL OR b.collection_date >= ${o.from ?? null}::date)
       AND (${o.to ?? null}::date IS NULL OR b.collection_date <= ${o.to ?? null}::date)
     ORDER BY b.collection_date DESC, b.created_at DESC
     LIMIT ${o.limit ?? 200}`;
}

export type BatchLineRow = { id: string; line_no: number; category_id: string; code: string; name: string; fund_code: string | null; method: string; amount_minor: string; reference: string | null };
export const batchLines = (tx: Tx, batchId: string) => tx<BatchLineRow[]>`
  SELECT l.id, l.line_no, l.category_id, c.code, c.name, c.fund_code, l.method, l.amount_minor::text, l.reference
    FROM collection_lines l JOIN collection_categories c ON c.id = l.category_id WHERE l.batch_id = ${batchId} ORDER BY l.line_no`;

export const batchEvents = (tx: Tx, batchId: string) => tx<{ action: string; from_status: string | null; to_status: string; note: string | null; at: Date; by: string | null }[]>`
  SELECT e.action, e.from_status, e.to_status, e.note, e.created_at AS at, u.display_name AS by
    FROM collection_batch_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.batch_id = ${batchId} ORDER BY e.created_at, e.id`;

export async function collectionMappings(tx: Tx, entityId: string) {
  return tx<{ mapping_key: string; account_id: string; fund_id: string | null }[]>`
    SELECT mapping_key, account_id, fund_id FROM posting_mappings WHERE financial_entity_id = ${entityId} AND source_module = 'collections'`;
}
